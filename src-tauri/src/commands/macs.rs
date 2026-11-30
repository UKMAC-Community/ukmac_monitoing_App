//! MACs (farms): list, create, edit and delete them, and read a MAC's whole workbook.
//!
//! In the server version the list and the workbooks are read from this computer's copy (what the server lets the
//! signed-in person see); creating, editing and deleting go to the server first (an admin's), then to the copy.

use serde_json::{Value, json};
use tauri::State;

use crate::commands::server::{guard_mac, lock, parse, pull_quietly, write};
use crate::db::Db;
use crate::db::copy::{self, ServerMac};
use crate::db::macs::{check_mac, clean, load_mac, mac_from_row, MAC_SELECT, workbook};
use crate::error::{CmdResult, err};
use crate::models::{Mac, MacInput, Workbook};
use crate::services::server::ServerState;

#[tauri::command]
pub fn list_macs(db: State<'_, Db>, server: State<'_, ServerState>) -> CmdResult<Vec<Mac>> {
    // Nobody signed in, nothing shown.
    if !server.signed_in() {
        return Ok(Vec::new());
    }
    let conn = db.conn.lock().map_err(err)?;
    let mut statement = conn
        .prepare(&format!("{MAC_SELECT} ORDER BY m.mac_name COLLATE NOCASE"))
        .map_err(err)?;
    let macs = statement
        .query_map([], mac_from_row)
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err);
    macs
}

/// The MAC's dates are dates the server takes (`YYYY-MM-DD`), or blank.
fn check_dates(input: &MacInput) -> CmdResult<()> {
    for (date, what) in [(&input.start_date, "start date"), (&input.end_date, "end date")] {
        let Some(text) = clean(date.clone()) else { continue };
        let bytes = text.as_bytes();
        let number = |from: usize, to: usize| text.get(from..to).filter(|part| part.bytes().all(|b| b.is_ascii_digit())).and_then(|part| part.parse::<u32>().ok());
        let valid = bytes.len() == 10
            && bytes[4] == b'-'
            && bytes[7] == b'-'
            && number(0, 4).is_some()
            && number(5, 7).is_some_and(|month| (1..=12).contains(&month))
            && number(8, 10).is_some_and(|day| (1..=31).contains(&day));
        if !valid {
            return Err(format!("The {what} must be a date like 2026-11-30."));
        }
    }
    Ok(())
}

/// A MAC as the server takes it: only the fields it knows, a blank one as null.
fn mac_body(input: &MacInput, name: &str, code: &str) -> Value {
    json!({
        "macName": name,
        "macCode": code,
        "macLocation": clean(input.mac_location.clone()),
        "latitude": input.latitude,
        "longitude": input.longitude,
        "startDate": clean(input.start_date.clone()),
        "endDate": clean(input.end_date.clone()),
        "crop": clean(input.crop.clone()),
        "note": clean(input.note.clone()),
    })
}

/// Makes a MAC on the server; a chili MAC (unless `use_template` is false) gets the template's tables from the
/// server's task catalog.
#[tauri::command]
pub async fn create_mac(db: State<'_, Db>, server: State<'_, ServerState>, input: MacInput) -> CmdResult<Mac> {
    create_mac_in(&db, &server, input).await
}

pub(crate) async fn create_mac_in(db: &Db, server: &ServerState, input: MacInput) -> CmdResult<Mac> {
    let session = server.session()?;
    let (name, code) = check_mac(&input)?;
    check_dates(&input)?;
    let crop = clean(input.crop.clone()).unwrap_or_else(|| "chili".into());
    let made: ServerMac = parse(server.post("/macs", &mac_body(&input, &name, &code)).await?)?;
    let mac_id = made.mac_id;
    write(db, server, &session, mac_id, |conn| copy::upsert_mac(conn, &made))?;
    let mut problem = None;
    if input.use_template.unwrap_or(true)
        && crop == "chili"
        && let Err(failure) = server.post(&format!("/macs/{mac_id}/tasks/install"), &json!({})).await
    {
        problem = Some(failure.plain());
    }
    // Its tables, as the server made them.
    pull_quietly(db, server, mac_id).await;
    if let Some(problem) = problem {
        return Err(format!("The MAC {code} was made, but its tables could not be added: {problem}"));
    }
    load_mac(&*lock(db)?, mac_id)
}

#[tauri::command]
pub async fn update_mac(db: State<'_, Db>, server: State<'_, ServerState>, mac_id: i64, input: MacInput) -> CmdResult<Mac> {
    update_mac_in(&db, &server, mac_id, input).await
}

pub(crate) async fn update_mac_in(db: &Db, server: &ServerState, mac_id: i64, input: MacInput) -> CmdResult<Mac> {
    let session = server.session()?;
    let (name, code) = check_mac(&input)?;
    check_dates(&input)?;
    guard_mac(&*lock(db)?, server, mac_id)?;
    let saved: ServerMac = parse(server.put(&format!("/macs/{mac_id}"), &mac_body(&input, &name, &code)).await?)?;
    write(db, server, &session, mac_id, |conn| copy::upsert_mac(conn, &saved))?;
    load_mac(&*lock(db)?, mac_id)
}

/// Deletes a MAC with everything in it (one already gone from the server goes from the copy too).
#[tauri::command]
pub async fn delete_mac(db: State<'_, Db>, server: State<'_, ServerState>, mac_id: i64) -> CmdResult<()> {
    delete_mac_in(&db, &server, mac_id).await
}

pub(crate) async fn delete_mac_in(db: &Db, server: &ServerState, mac_id: i64) -> CmdResult<()> {
    let session = server.session()?;
    guard_mac(&*lock(db)?, server, mac_id)?;
    match server.delete(&format!("/macs/{mac_id}")).await {
        Ok(_) => {}
        Err(failure) if failure.status() == Some(404) => {}
        Err(failure) => return Err(failure.into()),
    }
    write(db, server, &session, mac_id, |conn| conn.execute("DELETE FROM macs WHERE mac_id = ?1", [mac_id]))?;
    Ok(())
}

#[tauri::command]
pub fn get_workbook(db: State<'_, Db>, server: State<'_, ServerState>, mac_id: i64) -> CmdResult<Workbook> {
    let conn = db.conn.lock().map_err(err)?;
    guard_mac(&conn, &server, mac_id)?;
    workbook(&conn, mac_id)
}

/// Every MAC's tables and rows (the Power BI export of all farms).
#[tauri::command]
pub fn get_all_workbooks(db: State<'_, Db>, server: State<'_, ServerState>) -> CmdResult<Vec<Workbook>> {
    if !server.signed_in() {
        return Ok(Vec::new());
    }
    let conn = db.conn.lock().map_err(err)?;
    let ids = {
        let mut statement = conn
            .prepare("SELECT mac_id FROM macs ORDER BY mac_name COLLATE NOCASE")
            .map_err(err)?;
        statement
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?
    };
    ids.into_iter().map(|id| workbook(&conn, id)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(start: &str, end: &str) -> MacInput {
        serde_json::from_value(json!({"macName": "Farm", "macCode": "F-1", "startDate": start, "endDate": end})).unwrap()
    }

    #[test]
    fn a_mac_goes_to_the_server_with_the_fields_it_knows() {
        assert!(check_dates(&input("2026-11-01", "")).is_ok());
        assert!(check_dates(&input(" ", "2026-12-31")).is_ok());
        assert_eq!(check_dates(&input("01/11/2026", "")).unwrap_err(), "The start date must be a date like 2026-11-30.");
        assert!(check_dates(&input("2026-11-01", "2026-13-01")).unwrap_err().contains("end date"));
        let mut with_template = input("2026-11-01", " ");
        with_template.use_template = Some(true);
        with_template.mac_location = Some("  ".into());
        let body = mac_body(&with_template, "Farm", "F-1");
        let fields: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(fields.len(), 9);
        assert!(!fields.contains(&"useTemplate"), "the server refuses fields it doesn't know");
        assert_eq!(body["endDate"], Value::Null);
        assert_eq!(body["macLocation"], Value::Null);
        assert_eq!(body["startDate"], json!("2026-11-01"));
    }
}
