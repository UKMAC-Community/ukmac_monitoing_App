//! The server version's own commands (see docs/SERVER.md): sign in and out, the status, and the pull that brings this
//! computer's copy up to date. Also what the other commands share: the sign-in check, the server's path for a table,
//! and writing what the server accepted into the copy.
//!
//! The copy's lock (`db::Db`) is a plain mutex, so it is never held across a call to the server: the server is asked
//! first, then the copy is locked and written.

use std::collections::{HashMap, HashSet};
use std::sync::MutexGuard;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::State;

use crate::db::Db;
use crate::db::copy::{self, Farm, FarmSheet, RowPage, ServerImport, ServerMac, ServerRow, ServerSheet};
use crate::error::{CmdResult, err};
use crate::models::Column;
use crate::services::server::{Failure, ServerState, ServerStatus, Session, clean_url};

/// Rows asked for at a time when pulling (the server's most).
const PAGE: usize = 5000;

pub const CHANGED_MEANWHILE: &str =
    "The sign-in changed meanwhile, so this computer's copy was left as it is. Sync now to see the current data.";
pub const MAC_NOT_HERE: &str = "That MAC isn't in this computer's copy. Sync now, then try again.";
pub const SHEET_NOT_HERE: &str = "That table isn't in this computer's copy. Sync now, then try again.";

/// What a pull did.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullReport {
    /// MACs brought up to date.
    pub macs: usize,
    pub sheets: usize,
    pub rows: usize,
    /// MACs taken out of the copy (deleted on the server, or no longer this person's).
    pub removed: usize,
    /// `YYYY-MM-DD HH:MM:SS`, UTC.
    pub at: String,
    /// What went wrong with single MACs (the others were brought up to date).
    pub problems: Vec<String>,
}

// ----- what the other commands share -----------------------------------------------------------

pub(crate) fn lock(db: &Db) -> CmdResult<MutexGuard<'_, Connection>> {
    db.conn.lock().map_err(err)
}

/// The server's answer read as `T`.
pub(crate) fn parse<T: DeserializeOwned>(value: Value) -> Result<T, Failure> {
    serde_json::from_value(value).map_err(|error| Failure::Network(format!("The server's answer could not be read ({error}).")))
}

/// Writes what the server accepted into the copy: with the copy locked, only if the sign-in the work began under is
/// still the one now. The MAC is marked as changed, so a pull under way leaves it for the next pull.
pub(crate) fn write<T, E: std::fmt::Display>(
    db: &Db,
    server: &ServerState,
    session: &Session,
    mac_id: i64,
    change: impl FnOnce(&mut Connection) -> Result<T, E>,
) -> CmdResult<T> {
    let mut conn = lock(db)?;
    if server.epoch() != session.epoch {
        return Err(CHANGED_MEANWHILE.into());
    }
    server.wrote(mac_id);
    change(&mut conn).map_err(|error| format!("Saved on the server, but this computer's copy could not be updated ({error}). Sync now."))
}

/// Someone is signed in to the server and the MAC is in the copy (before a command reads or changes it).
pub(crate) fn guard_mac(conn: &Connection, server: &ServerState, mac_id: i64) -> CmdResult<()> {
    server.session()?;
    let here: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM macs WHERE mac_id = ?1)", [mac_id], |row| row.get(0))
        .map_err(err)?;
    if here { Ok(()) } else { Err(MAC_NOT_HERE.into()) }
}

/// Someone is signed in and the table is in the copy. Returns its MAC and its columns.
pub(crate) fn guard_sheet(conn: &Connection, server: &ServerState, sheet_id: i64) -> CmdResult<(i64, Vec<Column>)> {
    server.session()?;
    let found: Option<(i64, String)> = conn
        .query_row("SELECT mac_id, columns FROM sheets WHERE sheet_id = ?1", [sheet_id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()
        .map_err(err)?;
    let (mac_id, columns) = found.ok_or_else(|| SHEET_NOT_HERE.to_string())?;
    Ok((mac_id, serde_json::from_str(&columns).unwrap_or_default()))
}

/// The server's path for a table.
pub(crate) fn sheet_path(mac_id: i64, sheet_id: i64) -> String {
    format!("/macs/{mac_id}/sheets/{sheet_id}")
}

/// The keys nobody types into (the automatic ID, formulas): never sent to the server.
pub(crate) fn untyped_keys(columns: &[Column]) -> HashSet<String> {
    columns
        .iter()
        .filter(|column| column.auto || column.col_type == "formula")
        .map(|column| column.key.clone())
        .collect()
}

/// Brings one MAC's copy up to date after a change, if the server can be reached (else the next pull does).
pub(crate) async fn pull_quietly(db: &Db, server: &ServerState, mac_id: i64) {
    if let Err(error) = pull(db, server, Some(mac_id)).await {
        eprintln!("A MAC could not be synced after a change: {error}");
    }
}

// ----- pull -------------------------------------------------------------------------------------

/// Every row of a table, a page at a time.
async fn fetch_rows(server: &ServerState, base: &str) -> Result<Vec<ServerRow>, Failure> {
    let mut rows: Vec<ServerRow> = Vec::new();
    let mut seen = HashSet::new();
    let mut offset = 0usize;
    loop {
        let page: RowPage = parse(server.get(&format!("{base}/rows?limit={PAGE}&offset={offset}")).await?)?;
        let count = page.rows.len();
        // Rows added or deleted between pages can shift one into the next page: it is kept once.
        rows.extend(page.rows.into_iter().filter(|row| seen.insert(row.row_id)));
        offset += count;
        if count == 0 || offset as i64 >= page.total {
            return Ok(rows);
        }
    }
}

/// Everything the server lets this person see of one MAC.
async fn fetch_farm(server: &ServerState, mac: &ServerMac) -> Result<Farm, Failure> {
    let mac_id = mac.mac_id;
    // Visitors and developers get no tables (403); a MAC gone meanwhile answers 404.
    let sheets: Vec<ServerSheet> = match server.get(&format!("/macs/{mac_id}/sheets")).await {
        Ok(value) => parse(value)?,
        Err(failure) if failure.is_hidden() => Vec::new(),
        Err(failure) => return Err(failure),
    };
    let mut parts = Vec::with_capacity(sheets.len());
    for sheet in sheets {
        let base = sheet_path(mac_id, sheet.sheet_id);
        let rows = match fetch_rows(server, &base).await {
            Ok(rows) => rows,
            // Deleted since the list was read.
            Err(failure) if failure.status() == Some(404) => continue,
            Err(failure) if failure.status() == Some(403) => Vec::new(),
            Err(failure) => return Err(failure),
        };
        let imports: Vec<ServerImport> = match server.get(&format!("{base}/imports")).await {
            Ok(value) => parse(value)?,
            Err(failure) if failure.is_hidden() => Vec::new(),
            Err(failure) => return Err(failure),
        };
        parts.push(FarmSheet { sheet, rows, imports });
    }
    Ok(Farm { mac: mac.clone(), sheets: parts })
}

/// Brings the copy up to date: every MAC (or only `mac_id`) is fetched whole and replaces its copy, and MACs the
/// server no longer lists are taken out. A MAC changed here while it was being fetched is left for the next pull.
pub(crate) async fn pull(db: &Db, server: &ServerState, mac_id: Option<i64>) -> CmdResult<PullReport> {
    let _turn = server.pulling.lock().await;
    let session = server.session()?;
    let result = fetch_and_write(db, server, &session, mac_id).await;
    // Kept for the status, unless the sign-in changed meanwhile (then it is not this sign-in's pull).
    if server.epoch() == session.epoch {
        match &result {
            Ok(report) => {
                let problems = (!report.problems.is_empty()).then(|| report.problems.join("\n"));
                server.record_pull(Some(report.at.clone()), problems);
            }
            Err(message) => server.record_pull(None, Some(message.clone())),
        }
    }
    result
}

async fn fetch_and_write(db: &Db, server: &ServerState, session: &Session, mac_id: Option<i64>) -> CmdResult<PullReport> {
    // How many changes each MAC had when this pull began.
    let marks = server.writes();
    let listed: Vec<ServerMac> = parse(server.get("/macs").await?)?;
    let listed_ids: HashSet<i64> = listed.iter().map(|mac| mac.mac_id).collect();
    let mut problems = Vec::new();
    let mut farms = Vec::new();
    for mac in listed.iter().filter(|mac| mac_id.is_none_or(|id| id == mac.mac_id)) {
        match fetch_farm(server, mac).await {
            Ok(farm) => farms.push(farm),
            Err(Failure::SignedOut(message)) => return Err(message.into()),
            Err(failure) => problems.push(format!("{}: {}", mac.mac_code, failure.plain())),
        }
    }

    let at = copy::now_text();
    let changed_here = |now: &HashMap<i64, u64>, id: i64| now.get(&id) != marks.get(&id);
    let removed = {
        let mut conn = lock(db)?;
        if server.epoch() != session.epoch {
            return Err(CHANGED_MEANWHILE.into());
        }
        let now = server.writes();
        let gone: Vec<i64> = copy::mac_ids(&conn)
            .map_err(err)?
            .into_iter()
            .filter(|id| !listed_ids.contains(id) && !changed_here(&now, *id))
            .collect();
        copy::remove_macs(&mut conn, &gone).map_err(err)?
    };
    let (mut macs, mut sheets, mut rows) = (0, 0, 0);
    // One MAC at a time, each in one transaction, so the screens can read between them.
    for farm in &farms {
        let mut conn = lock(db)?;
        if server.epoch() != session.epoch {
            return Err(CHANGED_MEANWHILE.into());
        }
        if changed_here(&server.writes(), farm.mac.mac_id) {
            continue;
        }
        match copy::write_farm(&mut conn, farm) {
            Ok((farm_sheets, farm_rows)) => {
                macs += 1;
                sheets += farm_sheets;
                rows += farm_rows;
            }
            Err(error) => problems.push(format!("{}: this computer's copy could not be written ({error}).", farm.mac.mac_code)),
        }
    }
    Ok(PullReport { macs, sheets, rows, removed, at, problems })
}

// ----- sign in and out --------------------------------------------------------------------------

pub(crate) async fn sign_in(db: &Db, server: &ServerState, url: &str, email: &str, password: &str) -> CmdResult<ServerStatus> {
    let url = clean_url(url)?;
    let email = email.trim();
    if email.is_empty() || password.is_empty() {
        return Err("Enter your email and password.".into());
    }
    let pair = server.login(&url, email, password).await?;
    // The sign-in this computer had is ended on the server too.
    server.logout_quietly().await;
    {
        let _turn = server.hold_refresh().await;
        let mut conn = lock(db)?;
        // Another account's copy (or one nobody knows the owner of) is cleared before anything of this one is written.
        if server.begin_session(&url, pair)? {
            copy::wipe(&mut conn).map_err(err)?;
        }
    }
    // The copy is filled at once. A problem with it shows in lastError; it doesn't undo the sign-in.
    let _ = pull(db, server, None).await;
    Ok(server.status())
}

pub(crate) async fn sign_out(db: &Db, server: &ServerState) -> CmdResult<ServerStatus> {
    server.logout_quietly().await;
    {
        let _turn = server.hold_refresh().await;
        let mut conn = lock(db)?;
        let ended = server.end_session();
        let wiped = copy::wipe(&mut conn).map_err(err);
        ended?;
        wiped?;
    }
    Ok(server.status())
}

// ----- commands ---------------------------------------------------------------------------------

#[tauri::command]
pub fn server_status(server: State<'_, ServerState>) -> ServerStatus {
    server.status()
}

#[tauri::command]
pub async fn server_sign_in(
    db: State<'_, Db>,
    server: State<'_, ServerState>,
    url: String,
    email: String,
    password: String,
) -> CmdResult<ServerStatus> {
    sign_in(&db, &server, &url, &email, &password).await
}

#[tauri::command]
pub async fn server_sign_out(db: State<'_, Db>, server: State<'_, ServerState>) -> CmdResult<ServerStatus> {
    sign_out(&db, &server).await
}

/// Brings the copy up to date: every MAC, or only `mac_id`.
#[tauri::command]
pub async fn server_pull(db: State<'_, Db>, server: State<'_, ServerState>, mac_id: Option<i64>) -> CmdResult<PullReport> {
    pull(&db, &server, mac_id).await
}
