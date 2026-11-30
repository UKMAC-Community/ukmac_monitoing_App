//! Rows: add, edit, reorder and delete them, and undo an import.
//!
//! In the server version each change goes to the server first; only what the server accepted is written to this
//! computer's copy (see commands/server.rs). The server checks every value and numbers the IDs.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use rusqlite::{OptionalExtension, params};
use tauri::State;

use crate::commands::server::{guard_sheet, lock, parse, sheet_path, untyped_keys, write};
use crate::db::Db;
use crate::db::copy::{self, ServerImport, ServerRow};
use crate::db::rows::{load_rows_by_id, set_row_order};
use crate::error::{CmdResult, err};
use crate::models::{CellChange, ImportInfo, ImportRecord, Row};
use crate::services::server::ServerState;

/// The most rows, and about the most bytes, sent in one request (the server takes 5,000 rows and 5 MB at a time).
const MAX_ROWS_PER_REQUEST: usize = 5000;
const MAX_BYTES_PER_REQUEST: usize = 4 * 1024 * 1024;

/// The server's answer to added rows.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Added {
    rows: Vec<ServerRow>,
    #[serde(default)]
    import_id: Option<i64>,
}

/// The server's answer to an edited row.
#[derive(Deserialize)]
struct Updated {
    row: ServerRow,
}

/// Rows split into requests the server takes.
fn batches(rows: Vec<Map<String, Value>>) -> Vec<Vec<Map<String, Value>>> {
    let mut out = Vec::new();
    let mut batch = Vec::new();
    let mut bytes = 0;
    for row in rows {
        let size = serde_json::to_string(&row).map(|text| text.len() + 1).unwrap_or(0);
        if !batch.is_empty() && (batch.len() >= MAX_ROWS_PER_REQUEST || bytes + size > MAX_BYTES_PER_REQUEST) {
            out.push(std::mem::take(&mut batch));
            bytes = 0;
        }
        bytes += size;
        batch.push(row);
    }
    if !batch.is_empty() {
        out.push(batch);
    }
    out
}

/// Adds rows (`after_row_id`: right after that row, `0` at the top, else last). From an Excel import (`import`), the
/// rows are remembered as that import's, to take out again in one go; `replace` takes the table's rows out first.
#[tauri::command]
pub async fn add_rows(
    db: State<'_, Db>,
    server: State<'_, ServerState>,
    sheet_id: i64,
    rows: Vec<Map<String, Value>>,
    after_row_id: Option<i64>,
    import: Option<ImportInfo>,
) -> CmdResult<Vec<Row>> {
    add_rows_to(&db, &server, sheet_id, rows, after_row_id, import).await
}

pub(crate) async fn add_rows_to(
    db: &Db,
    server: &ServerState,
    sheet_id: i64,
    rows: Vec<Map<String, Value>>,
    after_row_id: Option<i64>,
    import: Option<ImportInfo>,
) -> CmdResult<Vec<Row>> {
    let session = server.session()?;
    let (mac_id, columns) = guard_sheet(&*lock(db)?, server, sheet_id)?;
    // The ID is the server's to number and formulas are worked out: neither is sent.
    let skip = untyped_keys(&columns);
    let rows: Vec<Map<String, Value>> = rows
        .into_iter()
        .map(|row| row.into_iter().filter(|(key, _)| !skip.contains(key)).collect())
        .collect();
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let path = format!("{}/rows", sheet_path(mac_id, sheet_id));
    let mut ids: Vec<i64> = Vec::new();
    let mut after = after_row_id;
    let mut mode = import.as_ref().map(|info| info.mode.clone());
    let mut first = 0usize;
    for (number, batch) in batches(rows).into_iter().enumerate() {
        let size = batch.len();
        let mut body = json!({ "rows": batch });
        if let Some(after) = after {
            body["afterRowId"] = json!(after);
        }
        if let (Some(info), Some(mode)) = (&import, &mode) {
            body["import"] = json!({ "fileName": info.file_name, "mode": mode });
        }
        let added: Added = match server.post(&path, &body).await.and_then(parse) {
            Ok(added) => added,
            Err(failure) => {
                // A refused value names its row as the person counts them (1, 2, 3… in what they added).
                let message = failure.describe(&|row| row.map(|index| format!("Row {}", first + index + 1)));
                return Err(if ids.is_empty() {
                    message
                } else {
                    format!("{} rows were saved; the rest were not. {message}", ids.len())
                });
            }
        };
        let replace = number == 0 && mode.as_deref() == Some("replace");
        write(db, server, &session, mac_id, |conn| {
            let tx = conn.transaction()?;
            if replace {
                tx.execute("DELETE FROM sheet_rows WHERE sheet_id = ?1", [sheet_id])?;
            }
            if let (Some(import_id), Some(info)) = (added.import_id, &import) {
                copy::upsert_import(
                    &tx,
                    &ServerImport {
                        import_id,
                        sheet_id,
                        file_name: info.file_name.trim().to_string(),
                        mode: mode.clone().unwrap_or_else(|| "append".into()),
                        row_count: size as i64,
                        imported_at: copy::now_text(),
                    },
                )?;
            }
            for row in &added.rows {
                copy::upsert_row(&tx, row)?;
            }
            tx.commit()
        })?;
        // The next batch goes after this one, and adds to the table (a replace happened with the first).
        if after.is_some() {
            after = added.rows.last().map(|row| row.row_id).or(after);
        }
        mode = mode.map(|_| "append".to_string());
        ids.extend(added.rows.iter().map(|row| row.row_id));
        first += size;
    }
    load_rows_by_id(&*lock(db)?, &ids)
}

/// Changes cells. Each row is sent with the version the screen showed (`CellChange.version`; the lowest, if its changes
/// carry several), else the one the copy has, so a row someone else changed meanwhile isn't overwritten: then the copy
/// takes the server's row and the command fails, and the screen loads the table again.
#[tauri::command]
pub async fn update_cells(
    db: State<'_, Db>,
    server: State<'_, ServerState>,
    sheet_id: i64,
    changes: Vec<CellChange>,
) -> CmdResult<Vec<Row>> {
    update_cells_in(&db, &server, sheet_id, changes).await
}

/// The version a row's edit is sent with: the lowest the screen gave with its changes (the oldest it showed), else the
/// copy's.
fn edit_version(given: Option<i64>, cached: i64) -> i64 {
    given.unwrap_or(cached)
}

/// The lowest of two versions given for one row's changes (none given: none).
fn lowest(a: Option<i64>, b: Option<i64>) -> Option<i64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}

/// One row's changes, as sent.
struct Edit {
    row_id: i64,
    version: i64,
    /// The row as the person sees it: "Row 5" (its place in the table).
    label: String,
    cells: Map<String, Value>,
}

pub(crate) async fn update_cells_in(db: &Db, server: &ServerState, sheet_id: i64, changes: Vec<CellChange>) -> CmdResult<Vec<Row>> {
    let session = server.session()?;
    let (mac_id, edits) = {
        let conn = lock(db)?;
        let (mac_id, columns) = guard_sheet(&conn, server, sheet_id)?;
        // An ID is the server's to give, and a formula is worked out: an edit to either is dropped.
        let skip = untyped_keys(&columns);
        // Per row: its cells, and the lowest version the screen gave with them.
        let mut by_row: Vec<(i64, Map<String, Value>, Option<i64>)> = Vec::new();
        for change in changes.into_iter().filter(|change| !skip.contains(&change.key)) {
            let value = match change.value.map(|value| value.trim().to_string()) {
                Some(value) if !value.is_empty() => Value::String(value),
                _ => Value::Null,
            };
            match by_row.iter_mut().find(|(row_id, _, _)| *row_id == change.row_id) {
                Some((_, cells, version)) => {
                    cells.insert(change.key, value);
                    *version = lowest(*version, change.version);
                }
                None => by_row.push((change.row_id, Map::from_iter([(change.key, value)]), change.version)),
            }
        }
        let mut edits = Vec::with_capacity(by_row.len());
        for (row_id, cells, given) in by_row {
            let found: Option<(i64, f64)> = conn
                .query_row(
                    "SELECT version, position FROM sheet_rows WHERE row_id = ?1 AND sheet_id = ?2",
                    params![row_id, sheet_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(err)?;
            // Not in the copy: nothing to change (as before).
            let Some((cached, position)) = found else { continue };
            let place: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sheet_rows WHERE sheet_id = ?1 AND (position < ?2 OR (position = ?2 AND row_id <= ?3))",
                    params![sheet_id, position, row_id],
                    |row| row.get(0),
                )
                .map_err(err)?;
            edits.push(Edit { row_id, version: edit_version(given, cached), label: format!("Row {place}"), cells });
        }
        (mac_id, edits)
    };
    let base = sheet_path(mac_id, sheet_id);
    let mut ids = Vec::with_capacity(edits.len());
    for edit in edits {
        let body = json!({ "version": edit.version, "cells": edit.cells });
        match server.patch(&format!("{base}/rows/{}", edit.row_id), &body).await.and_then(parse::<Updated>) {
            // Kept at once, so a later row's failure never leaves this one's old version in the copy.
            Ok(updated) => {
                write(db, server, &session, mac_id, |conn| copy::upsert_row(conn, &updated.row))?;
                ids.push(edit.row_id);
            }
            Err(failure) if failure.status() == Some(409) => {
                let current = failure
                    .details()
                    .and_then(|details| details.get("row"))
                    .and_then(|row| serde_json::from_value::<ServerRow>(row.clone()).ok());
                if let Some(current) = current {
                    write(db, server, &session, mac_id, |conn| copy::upsert_row(conn, &current))?;
                }
                return Err(format!(
                    "{} was changed by someone else meanwhile, so this change was not saved. The table now shows the row as it is on the server; make the change again if it is still needed.",
                    edit.label
                ));
            }
            Err(failure) if failure.status() == Some(404) => {
                // Deleted on the server, or no longer this person's to see: it goes from the copy too.
                write(db, server, &session, mac_id, |conn| {
                    conn.execute("DELETE FROM sheet_rows WHERE row_id = ?1 AND sheet_id = ?2", params![edit.row_id, sheet_id])
                })?;
                return Err(format!(
                    "{} is no longer on the server ({}), so it was taken out of this computer's copy.",
                    edit.label,
                    failure.plain().trim_end_matches('.')
                ));
            }
            Err(failure) => return Err(failure.describe(&|_| Some(edit.label.clone()))),
        }
    }
    load_rows_by_id(&*lock(db)?, &ids)
}

/// The rows in this order (sorted or moved in the sheet): the ones named first, the rest after them in their order.
#[tauri::command]
pub async fn reorder_rows(db: State<'_, Db>, server: State<'_, ServerState>, sheet_id: i64, row_ids: Vec<i64>) -> CmdResult<()> {
    reorder_rows_in(&db, &server, sheet_id, row_ids).await
}

pub(crate) async fn reorder_rows_in(db: &Db, server: &ServerState, sheet_id: i64, row_ids: Vec<i64>) -> CmdResult<()> {
    let session = server.session()?;
    let (mac_id, _) = guard_sheet(&*lock(db)?, server, sheet_id)?;
    server
        .put(&format!("{}/rows/order", sheet_path(mac_id, sheet_id)), &json!({ "rowIds": row_ids }))
        .await?;
    // The same order the server gave them: the ones named first, the rest after, numbered 1, 2, 3….
    write(db, server, &session, mac_id, |conn| -> CmdResult<()> {
        let tx = conn.transaction().map_err(err)?;
        set_row_order(&tx, sheet_id, &row_ids)?;
        tx.commit().map_err(err)
    })
}

#[tauri::command]
pub async fn delete_rows(db: State<'_, Db>, server: State<'_, ServerState>, sheet_id: i64, row_ids: Vec<i64>) -> CmdResult<()> {
    delete_rows_in(&db, &server, sheet_id, row_ids).await
}

/// Deletes rows on the server (farm staff: only their own), then from the copy. A row the server didn't delete is
/// either gone already or not this person's, and then not in their copy either.
pub(crate) async fn delete_rows_in(db: &Db, server: &ServerState, sheet_id: i64, row_ids: Vec<i64>) -> CmdResult<()> {
    let session = server.session()?;
    let (mac_id, _) = guard_sheet(&*lock(db)?, server, sheet_id)?;
    let mut ids = row_ids;
    ids.sort_unstable();
    ids.dedup();
    let path = format!("{}/rows/delete", sheet_path(mac_id, sheet_id));
    for part in ids.chunks(MAX_ROWS_PER_REQUEST) {
        server.post(&path, &json!({ "rowIds": part })).await?;
        write(db, server, &session, mac_id, |conn| {
            let tx = conn.transaction()?;
            for row_id in part {
                tx.execute("DELETE FROM sheet_rows WHERE row_id = ?1 AND sheet_id = ?2", params![row_id, sheet_id])?;
            }
            tx.commit()
        })?;
    }
    Ok(())
}

#[tauri::command]
pub fn list_imports(db: State<'_, Db>, server: State<'_, ServerState>, sheet_id: i64) -> CmdResult<Vec<ImportRecord>> {
    let conn = db.conn.lock().map_err(err)?;
    guard_sheet(&conn, &server, sheet_id)?;
    let mut statement = conn
        .prepare(
            "SELECT i.import_id, i.sheet_id, i.file_name, i.mode, i.row_count,
                (SELECT COUNT(*) FROM sheet_rows r WHERE r.import_id = i.import_id),
                i.imported_at
             FROM imports i WHERE i.sheet_id = ?1 ORDER BY i.import_id DESC",
        )
        .map_err(err)?;
    let imports = statement
        .query_map([sheet_id], |row| {
            Ok(ImportRecord {
                import_id: row.get(0)?,
                sheet_id: row.get(1)?,
                file_name: row.get(2)?,
                mode: row.get(3)?,
                row_count: row.get(4)?,
                rows_left: row.get(5)?,
                imported_at: row.get(6)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err);
    imports
}

/// Takes out the rows an import brought (those still there). Returns how many the server took out.
#[tauri::command]
pub async fn undo_import(db: State<'_, Db>, server: State<'_, ServerState>, import_id: i64) -> CmdResult<i64> {
    undo_import_in(&db, &server, import_id).await
}

pub(crate) async fn undo_import_in(db: &Db, server: &ServerState, import_id: i64) -> CmdResult<i64> {
    let session = server.session()?;
    let (sheet_id, mac_id) = {
        let conn = lock(db)?;
        let found: Option<(i64, i64)> = conn
            .query_row(
                "SELECT i.sheet_id, s.mac_id FROM imports i JOIN sheets s ON s.sheet_id = i.sheet_id WHERE i.import_id = ?1",
                [import_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(err)?;
        found.ok_or_else(|| "That import isn't in this computer's copy. Sync now, then try again.".to_string())?
    };
    let answer = server
        .delete(&format!("{}/imports/{import_id}", sheet_path(mac_id, sheet_id)))
        .await?;
    let deleted = answer.get("deleted").and_then(Value::as_i64).unwrap_or(0);
    write(db, server, &session, mac_id, |conn| {
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM sheet_rows WHERE import_id = ?1 AND sheet_id = ?2", params![import_id, sheet_id])?;
        tx.execute("DELETE FROM imports WHERE import_id = ?1", [import_id])?;
        tx.commit()
    })?;
    Ok(deleted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edit_is_sent_with_the_oldest_version_the_screen_showed() {
        // None given: the copy's.
        assert_eq!(edit_version(None, 4), 4);
        // Given: the screen's, even when the copy is newer (the server then answers 409).
        assert_eq!(edit_version(Some(2), 4), 2);
        assert_eq!(edit_version(Some(5), 4), 5);
        // Several changes to one row: the lowest of the versions they carry; one without a version doesn't count.
        let versions = [Some(3), None, Some(2), Some(6)];
        let picked = versions.into_iter().fold(None, lowest);
        assert_eq!(picked, Some(2));
        assert_eq!(edit_version(picked, 7), 2);
        assert_eq!([None, None].into_iter().fold(None, lowest), None);
        // As the screens send it: `version` is optional.
        let change: CellChange = serde_json::from_value(serde_json::json!({"rowId": 1, "key": "c2", "value": "A"})).unwrap();
        assert_eq!(change.version, None);
        let change: CellChange =
            serde_json::from_value(serde_json::json!({"rowId": 1, "key": "c2", "value": null, "version": 3})).unwrap();
        assert_eq!(change.version, Some(3));
    }

    #[test]
    fn big_imports_are_sent_in_parts_the_server_takes() {
        let row = |n: usize| Map::from_iter([("c2".to_string(), Value::String(format!("plot {n}")))]);
        let parts = batches((0..12_001).map(row).collect());
        assert_eq!(parts.iter().map(Vec::len).collect::<Vec<_>>(), [5000, 5000, 2001]);
        // Wide rows are cut by size first.
        let wide = |_: usize| Map::from_iter((0..300).map(|c| (format!("c{c}"), Value::String("x".repeat(40)))));
        let parts = batches((0..1000).map(wide).collect());
        assert!(parts.len() > 1);
        assert!(parts.iter().all(|part| serde_json::to_string(part).unwrap().len() <= MAX_BYTES_PER_REQUEST + 1024));
        assert_eq!(parts.iter().map(Vec::len).sum::<usize>(), 1000);
        assert!(batches(Vec::new()).is_empty());
    }
}
