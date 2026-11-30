//! Tables: create, rename, re-column, reorder and delete them, and keep their dashboards.
//!
//! In the server version each change goes to the server first (only an admin may make these); what it accepted is
//! written to this computer's copy. The server gives new columns their keys. It doesn't rewrite formulas and links
//! that name a renamed table or column, so that is done here as before, and the other tables' columns are sent too.

use std::collections::HashSet;

use serde_json::{Map, Value, json};
use tauri::State;

use crate::commands::rows::add_rows_to;
use crate::commands::server::{guard_mac, guard_sheet, lock, parse, pull_quietly, sheet_path, write};
use crate::db::Db;
use crate::db::copy::{self, ServerSheet};
use crate::db::macs::clean;
use crate::db::rows::load_rows;
use crate::db::sheets::{assign_keys, check_title, load_sheet, load_sheets, replace_ref, rewrite_columns, table_refs};
use crate::error::{CmdResult, err};
use crate::models::{Column, Sheet, SheetWithRows};
use crate::services::server::{ServerState, Session};
use crate::services::template;

/// Sends a table's columns; the copy takes the table as the server saved it.
async fn send_columns(
    db: &Db,
    server: &ServerState,
    session: &Session,
    mac_id: i64,
    sheet_id: i64,
    columns: &[Column],
) -> CmdResult<ServerSheet> {
    let saved: ServerSheet = parse(
        server
            .put(&format!("{}/columns", sheet_path(mac_id, sheet_id)), &json!({ "columns": columns }))
            .await?,
    )?;
    write(db, server, session, mac_id, |conn| copy::upsert_sheet(conn, &saved))?;
    Ok(saved)
}

/// Other tables of the MAC whose formulas or links `rewrite` changes get the new text, on the server and here.
/// Returns what couldn't be sent, by table.
async fn rewrite_others(
    db: &Db,
    server: &ServerState,
    session: &Session,
    others: Vec<Sheet>,
    rewrite: &(dyn Fn(&str) -> String + Sync),
) -> Vec<String> {
    let mut problems = Vec::new();
    for mut other in others {
        if !rewrite_columns(&mut other.columns, rewrite) {
            continue;
        }
        if let Err(problem) = send_columns(db, server, session, other.mac_id, other.sheet_id, &other.columns).await {
            problems.push(format!("{}: {problem}", other.title));
        }
    }
    problems
}

/// The columns a table is made with, sent: the editor's, or a date and a note; an ID column first if there is none.
fn new_columns(columns: Option<Vec<Column>>) -> CmdResult<Vec<Column>> {
    let mut columns = columns.unwrap_or_else(|| vec![Column::new("Date", "date"), Column::new("Note", "text")]);
    if !columns.iter().any(|column| column.auto) {
        columns.insert(0, template::id_column());
    }
    // Checked as before (names, types); the server gives the keys.
    assign_keys(&mut columns.clone(), 1)?;
    Ok(columns)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_sheet(
    db: State<'_, Db>,
    server: State<'_, ServerState>,
    mac_id: i64,
    title: String,
    heading: Option<String>,
    about: Option<String>,
    icon: Option<String>,
    columns: Option<Vec<Column>>,
    rows: Option<Vec<Map<String, Value>>>,
) -> CmdResult<SheetWithRows> {
    create_sheet_in(&db, &server, mac_id, title, heading, about, icon, columns, rows).await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn create_sheet_in(
    db: &Db,
    server: &ServerState,
    mac_id: i64,
    title: String,
    heading: Option<String>,
    about: Option<String>,
    icon: Option<String>,
    columns: Option<Vec<Column>>,
    rows: Option<Vec<Map<String, Value>>>,
) -> CmdResult<SheetWithRows> {
    let session = server.session()?;
    let title = check_title(&title)?;
    guard_mac(&*lock(db)?, server, mac_id)?;
    let columns = new_columns(columns)?;
    let body = json!({
        "title": title,
        "heading": clean(heading),
        "icon": clean(icon),
        "about": about.as_deref().unwrap_or("").trim(),
        "columns": columns,
    });
    let made: ServerSheet = parse(server.post(&format!("/macs/{mac_id}/sheets"), &body).await?)?;
    let sheet_id = made.sheet_id;
    write(db, server, &session, mac_id, |conn| copy::upsert_sheet(conn, &made))?;
    if let Some(rows) = rows.filter(|rows| !rows.is_empty()) {
        // The server keys every column afresh (c1, c2… in order): the rows' cells follow their columns there.
        let given: Vec<Column> = serde_json::from_value(made.columns.clone()).unwrap_or_default();
        let keys: std::collections::HashMap<&str, &str> = columns
            .iter()
            .zip(&given)
            .filter(|(sent, _)| !sent.key.is_empty())
            .map(|(sent, saved)| (sent.key.as_str(), saved.key.as_str()))
            .collect();
        let rows: Vec<Map<String, Value>> = rows
            .into_iter()
            .map(|row| {
                row.into_iter()
                    .filter_map(|(key, value)| keys.get(key.as_str()).map(|saved| (saved.to_string(), value)))
                    .collect()
            })
            .collect();
        if let Err(problem) = add_rows_to(db, server, sheet_id, rows, None, None).await {
            return Err(format!("The table {title} was made, but its rows were not added. {problem}"));
        }
    }
    let conn = lock(db)?;
    let sheet = load_sheet(&conn, sheet_id)?;
    let rows = load_rows(&conn, sheet_id)?;
    Ok(SheetWithRows { sheet, rows })
}

#[tauri::command]
pub async fn update_sheet(
    db: State<'_, Db>,
    server: State<'_, ServerState>,
    sheet_id: i64,
    title: String,
    heading: Option<String>,
    about: Option<String>,
    icon: Option<String>,
) -> CmdResult<Sheet> {
    update_sheet_in(&db, &server, sheet_id, title, heading, about, icon).await
}

pub(crate) async fn update_sheet_in(
    db: &Db,
    server: &ServerState,
    sheet_id: i64,
    title: String,
    heading: Option<String>,
    about: Option<String>,
    icon: Option<String>,
) -> CmdResult<Sheet> {
    let session = server.session()?;
    let title = check_title(&title)?;
    let (before, others) = {
        let conn = lock(db)?;
        let (mac_id, _) = guard_sheet(&conn, server, sheet_id)?;
        let before = load_sheet(&conn, sheet_id)?;
        let others: Vec<Sheet> = load_sheets(&conn, mac_id)?.into_iter().filter(|other| other.sheet_id != sheet_id).collect();
        (before, others)
    };
    let mac_id = before.mac_id;
    // The server sets every field: what wasn't given keeps what the table has.
    let body = json!({
        "title": title,
        "heading": clean(heading).unwrap_or_else(|| before.heading.clone()),
        "icon": clean(icon).or_else(|| before.icon.clone()),
        "about": about.map(|text| text.trim().to_string()).unwrap_or_else(|| before.about.clone()),
    });
    let saved: ServerSheet = parse(server.put(&sheet_path(mac_id, sheet_id), &body).await?)?;
    write(db, server, &session, mac_id, |conn| copy::upsert_sheet(conn, &saved))?;
    // Renamed: the formulas and links naming it follow.
    if before.title != title {
        let old_refs = table_refs(&before.title);
        let new_ref = format!("'{}'[", title.replace('\'', "''"));
        let rewrite = |text: &str| old_refs.iter().fold(text.to_string(), |acc, old| replace_ref(&acc, old, &new_ref));
        let problems = rewrite_others(db, server, &session, others, &rewrite).await;
        if !problems.is_empty() {
            return Err(format!(
                "The table was renamed, but the formulas that name it in other tables could not all be updated: {}",
                problems.join("; ")
            ));
        }
    }
    load_sheet(&*lock(db)?, sheet_id)
}

/// What the chili template gives a table (by the `template_key` it was made with): its columns now, and the ones it
/// used to give that are gone. A table made before can be brought up to date with them.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateColumns {
    pub columns: Vec<Column>,
    pub retired: Vec<template::Retired>,
}

#[tauri::command]
pub fn template_columns(template_key: String) -> TemplateColumns {
    let (columns, retired) = template::columns_and_retired(&template_key);
    TemplateColumns { columns, retired }
}

/// Saves a table's columns as the editor has them: new ones get keys (from the server), a column left out is gone, a
/// renamed one's formulas and links follow it.
#[tauri::command]
pub async fn save_columns(db: State<'_, Db>, server: State<'_, ServerState>, sheet_id: i64, columns: Vec<Column>) -> CmdResult<Sheet> {
    save_columns_in(&db, &server, sheet_id, columns).await
}

pub(crate) async fn save_columns_in(db: &Db, server: &ServerState, sheet_id: i64, columns: Vec<Column>) -> CmdResult<Sheet> {
    let session = server.session()?;
    let (before, next_key, others) = {
        let conn = lock(db)?;
        let (mac_id, _) = guard_sheet(&conn, server, sheet_id)?;
        let before = load_sheet(&conn, sheet_id)?;
        let next_key: i64 = conn
            .query_row("SELECT next_key FROM sheets WHERE sheet_id = ?1", [sheet_id], |row| row.get(0))
            .map_err(err)?;
        let others: Vec<Sheet> = load_sheets(&conn, mac_id)?.into_iter().filter(|other| other.sheet_id != sheet_id).collect();
        (before, next_key, others)
    };
    let mac_id = before.mac_id;
    let known: HashSet<String> = before.columns.iter().map(|c| c.key.clone()).collect();
    let mut columns: Vec<Column> = columns
        .into_iter()
        .map(|mut column| {
            // A key the table never gave is a new column's.
            if !known.contains(&column.key) {
                column.key.clear();
            }
            column
        })
        .collect();
    // Checked and tidied as before; a key given twice becomes a new column's.
    assign_keys(&mut columns, next_key)?;

    // Renamed columns: name → new name, for this table's formulas and the other tables' links to it.
    let renamed: Vec<(String, String)> = before
        .columns
        .iter()
        .filter_map(|old| {
            columns
                .iter()
                .find(|new| new.key == old.key && new.name != old.name)
                .map(|new| (old.name.clone(), new.name.clone()))
        })
        .filter(|(old, _)| !columns.iter().any(|column| &column.name == old))
        .collect();
    if !renamed.is_empty() {
        rewrite_columns(&mut columns, &|text: &str| {
            renamed.iter().fold(text.to_string(), |acc, (old, new)| {
                acc.replace(&format!("[{old}]"), &format!("[{new}]"))
                    .replace(&format!("› {old}]"), &format!("› {new}]"))
            })
        });
    }
    // The server gives new columns their keys: theirs go empty.
    for column in columns.iter_mut().filter(|column| !known.contains(&column.key)) {
        column.key.clear();
    }
    let saved = send_columns(db, server, &session, mac_id, sheet_id, &columns).await?;

    let mut problems = Vec::new();
    if !renamed.is_empty() {
        let refs = table_refs(&before.title);
        let rewrite = |text: &str| {
            renamed.iter().fold(text.to_string(), |acc, (old, new)| {
                refs.iter().fold(acc, |acc, table| acc.replace(&format!("{table}{old}]"), &format!("{table}{new}]")))
            })
        };
        problems = rewrite_others(db, server, &session, others, &rewrite).await;
    }
    // A table that has just gained an ID column has its rows numbered by the server: they are fetched again.
    let auto = |columns: &[Column]| columns.iter().find(|column| column.auto).map(|column| column.key.clone());
    let after: Vec<Column> = serde_json::from_value(saved.columns).unwrap_or_default();
    if auto(&after).is_some() && auto(&after) != auto(&before.columns) {
        pull_quietly(db, server, mac_id).await;
    }
    if !problems.is_empty() {
        return Err(format!(
            "The columns were saved, but the formulas that name them in other tables could not all be updated: {}",
            problems.join("; ")
        ));
    }
    load_sheet(&*lock(db)?, sheet_id)
}

/// Saves a table's dashboard (null: back to the suggested one).
#[tauri::command]
pub async fn save_dashboard(
    db: State<'_, Db>,
    server: State<'_, ServerState>,
    sheet_id: i64,
    dashboard: Option<Value>,
) -> CmdResult<Sheet> {
    save_dashboard_in(&db, &server, sheet_id, dashboard).await
}

pub(crate) async fn save_dashboard_in(db: &Db, server: &ServerState, sheet_id: i64, dashboard: Option<Value>) -> CmdResult<Sheet> {
    let session = server.session()?;
    let (mac_id, _) = guard_sheet(&*lock(db)?, server, sheet_id)?;
    let saved: ServerSheet = parse(
        server
            .put(&format!("{}/dashboard", sheet_path(mac_id, sheet_id)), &json!({ "dashboard": dashboard }))
            .await?,
    )?;
    write(db, server, &session, mac_id, |conn| copy::upsert_sheet(conn, &saved))?;
    load_sheet(&*lock(db)?, sheet_id)
}

/// Deletes a table with its rows (one already gone from the server goes from the copy too).
#[tauri::command]
pub async fn delete_sheet(db: State<'_, Db>, server: State<'_, ServerState>, sheet_id: i64) -> CmdResult<()> {
    delete_sheet_in(&db, &server, sheet_id).await
}

pub(crate) async fn delete_sheet_in(db: &Db, server: &ServerState, sheet_id: i64) -> CmdResult<()> {
    let session = server.session()?;
    let (mac_id, _) = guard_sheet(&*lock(db)?, server, sheet_id)?;
    match server.delete(&sheet_path(mac_id, sheet_id)).await {
        Ok(_) => {}
        Err(failure) if failure.status() == Some(404) => {}
        Err(failure) => return Err(failure.into()),
    }
    write(db, server, &session, mac_id, |conn| conn.execute("DELETE FROM sheets WHERE sheet_id = ?1", [sheet_id]))?;
    Ok(())
}

/// The tables in this order in the sidebar; any not named keep their order after them.
#[tauri::command]
pub async fn reorder_sheets(db: State<'_, Db>, server: State<'_, ServerState>, mac_id: i64, sheet_ids: Vec<i64>) -> CmdResult<()> {
    reorder_sheets_in(&db, &server, mac_id, sheet_ids).await
}

pub(crate) async fn reorder_sheets_in(db: &Db, server: &ServerState, mac_id: i64, sheet_ids: Vec<i64>) -> CmdResult<()> {
    let session = server.session()?;
    guard_mac(&*lock(db)?, server, mac_id)?;
    server
        .put(&format!("/macs/{mac_id}/sheets/order"), &json!({ "sheetIds": sheet_ids }))
        .await?;
    // As the server orders them: the ones named first, the rest after in their order, numbered 1, 2, 3….
    write(db, server, &session, mac_id, |conn| {
        let tx = conn.transaction()?;
        let current: Vec<i64> = {
            let mut statement = tx.prepare("SELECT sheet_id FROM sheets WHERE mac_id = ?1 ORDER BY display_order, sheet_id")?;
            statement.query_map([mac_id], |row| row.get(0))?.collect::<Result<_, _>>()?
        };
        let mut seen = HashSet::new();
        let order: Vec<i64> = sheet_ids
            .iter()
            .copied()
            .filter(|id| current.contains(id) && seen.insert(*id))
            .chain(current.iter().copied().filter(|id| !sheet_ids.contains(id)))
            .collect();
        for (index, sheet_id) in order.iter().enumerate() {
            tx.execute(
                "UPDATE sheets SET display_order = ?3 WHERE sheet_id = ?1 AND mac_id = ?2",
                rusqlite::params![sheet_id, mac_id, index as i64 + 1],
            )?;
        }
        tx.commit()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_template_gives_a_tables_columns_by_its_key() {
        let qc = template_columns("qa-qc-management".into());
        assert_eq!(qc.columns.len(), 288);
        assert_eq!(qc.columns[0].name, "ID");
        assert_eq!(qc.columns[1].name, "Date");
        // Keys are the table's to give: none here.
        assert!(qc.columns.iter().all(|column| column.key.is_empty()));
        // What the table had and no longer has: its planned dates, days, plant averages and pest totals, the dashboards' sums and the checks.
        assert_eq!(qc.retired.len(), 34 + 5 + 7);
        assert!(
            qc.retired
                .iter()
                .any(|old| old.name == "Days after transplant")
        );
        assert!(
            qc.retired
                .iter()
                .any(|old| old.group.as_deref() == Some("Plant average"))
        );
        let none = template_columns("not-a-template".into());
        assert!(none.columns.is_empty() && none.retired.is_empty());
        let other = template_columns("nursery-batches".into());
        assert!(!other.columns.is_empty() && other.retired.is_empty());
        assert!(template_columns(String::new()).columns.is_empty());
    }
}
