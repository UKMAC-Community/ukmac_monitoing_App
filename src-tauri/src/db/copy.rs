//! The server version's local copy (`server.db`): what the server sent, written in under the server's own ids.
//!
//! - A pull replaces a MAC's copy whole (its details, tables, imports and rows) in one transaction (`write_farm`).
//! - A change the server accepted writes just what it sent back (`upsert_mac`, `upsert_sheet`, `upsert_row`…).
//! - Columns and dashboards are kept as the JSON the server sends; times as the app keeps them, `YYYY-MM-DD HH:MM:SS`
//!   in UTC (the server sends RFC 3339).
//! - Signing out, or in as someone else, clears every MAC (`wipe`); the settings stay.

use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::Value;

/// A MAC as the server sends it (`GET /macs`).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerMac {
    pub mac_id: i64,
    pub mac_uuid: String,
    pub mac_name: String,
    pub mac_code: String,
    #[serde(default)]
    pub mac_location: Option<String>,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    #[serde(default)]
    pub start_date: Option<String>,
    #[serde(default)]
    pub end_date: Option<String>,
    #[serde(default = "chili")]
    pub crop: String,
    #[serde(default)]
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// admin, developer, manager, farm_staff or visitor.
    #[serde(default)]
    pub my_role: Option<String>,
}

fn chili() -> String {
    "chili".into()
}

fn my_tables() -> String {
    "My tables".into()
}

fn one() -> i64 {
    1
}

fn append() -> String {
    "append".into()
}

/// A table as the server sends it (`GET /macs/{mac}/sheets`).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSheet {
    pub sheet_id: i64,
    pub mac_id: i64,
    pub title: String,
    #[serde(default = "my_tables")]
    pub heading: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub template_key: Option<String>,
    #[serde(default)]
    pub columns: Value,
    #[serde(default = "one")]
    pub next_key: i64,
    #[serde(default)]
    pub display_order: i64,
    #[serde(default)]
    pub dashboard: Option<Value>,
    pub created_at: String,
    pub updated_at: String,
}

/// A row as the server sends it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRow {
    pub row_id: i64,
    pub sheet_id: i64,
    pub position: f64,
    #[serde(default)]
    pub data: Value,
    #[serde(default)]
    pub import_id: Option<i64>,
    #[serde(default = "one")]
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub created_by_email: Option<String>,
    #[serde(default)]
    pub updated_by_email: Option<String>,
}

/// An import (rows from a file, which can be taken out again in one go) as the server sends it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerImport {
    pub import_id: i64,
    pub sheet_id: i64,
    pub file_name: String,
    #[serde(default = "append")]
    pub mode: String,
    #[serde(default)]
    pub row_count: i64,
    pub imported_at: String,
}

/// A page of rows (`GET …/rows?limit&offset`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowPage {
    pub rows: Vec<ServerRow>,
    #[serde(default)]
    pub total: i64,
}

/// One MAC as fetched for a pull: everything the server lets the signed-in person see of it.
#[derive(Clone, Debug)]
pub struct Farm {
    pub mac: ServerMac,
    pub sheets: Vec<FarmSheet>,
}

#[derive(Clone, Debug)]
pub struct FarmSheet {
    pub sheet: ServerSheet,
    pub rows: Vec<ServerRow>,
    pub imports: Vec<ServerImport>,
}

// ----- times ------------------------------------------------------------------------------------

/// Days since 1970-01-01 of a date (proleptic Gregorian).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = (if year >= 0 { year } else { year - 399 }) / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// The date `days` after 1970-01-01.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// Seconds since 1970 (UTC) of an RFC 3339 time: `2026-11-29T10:15:00Z`, `…00.123456Z`, `…+07:00`. None if it
/// isn't one.
fn epoch_seconds(text: &str) -> Option<i64> {
    let text = text.trim();
    let bytes = text.as_bytes();
    if bytes.len() < 19 {
        return None;
    }
    let number = |from: usize, to: usize| -> Option<i64> {
        let part = text.get(from..to)?;
        part.bytes().all(|b| b.is_ascii_digit()).then(|| part.parse().ok())?
    };
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if bytes[4] != b'-' || bytes[7] != b'-' || !matches!(bytes[10], b'T' | b't' | b' ') || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let mut rest = &text[19..];
    if let Some(fraction) = rest.strip_prefix('.') {
        let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        rest = &fraction[digits..];
    }
    let offset = match rest {
        "" | "Z" | "z" => 0,
        _ => {
            let sign = match rest.as_bytes()[0] {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let zone = &rest[1..];
            let digits = |part: &str| -> Option<i64> {
                (part.len() == 2 && part.bytes().all(|b| b.is_ascii_digit())).then(|| part.parse().ok())?
            };
            let (hours, minutes) = match zone.len() {
                5 if zone.as_bytes()[2] == b':' => (digits(&zone[..2])?, digits(&zone[3..])?),
                4 => (digits(&zone[..2])?, digits(&zone[2..])?),
                2 => (digits(zone)?, 0),
                _ => return None,
            };
            if hours > 23 || minutes > 59 {
                return None;
            }
            sign * (hours * 3600 + minutes * 60)
        }
    };
    Some(days_from_civil(year, month, day) * 86_400 + hour * 3600 + minute * 60 + second.min(59) - offset)
}

/// `YYYY-MM-DD HH:MM:SS` (UTC) of seconds since 1970.
fn format_utc(seconds: i64) -> String {
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    let time = seconds.rem_euclid(86_400);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        time / 3600,
        time % 3600 / 60,
        time % 60
    )
}

/// A server time (RFC 3339) as the app keeps times: `YYYY-MM-DD HH:MM:SS`, UTC. Text that isn't one is kept as it
/// came, without its `T`.
pub fn utc_text(text: &str) -> String {
    epoch_seconds(text)
        .map(format_utc)
        .unwrap_or_else(|| text.trim().replacen('T', " ", 1).chars().take(19).collect())
}

/// Now, as the app keeps times.
pub fn now_text() -> String {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    format_utc(seconds)
}

// ----- writing ----------------------------------------------------------------------------------

/// A MAC's details. Another MAC in the copy with the same code or uuid (the server moved them since that one was
/// fetched) gets a stand-in until it is pulled again, so the two never clash here.
pub fn upsert_mac(conn: &Connection, mac: &ServerMac) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE macs SET mac_code = mac_code || '~' || mac_id WHERE mac_id <> ?1 AND mac_code = ?2",
        params![mac.mac_id, mac.mac_code],
    )?;
    conn.execute(
        "UPDATE macs SET mac_uuid = mac_uuid || '~' || mac_id WHERE mac_id <> ?1 AND mac_uuid = ?2",
        params![mac.mac_id, mac.mac_uuid],
    )?;
    conn.execute(
        "INSERT INTO macs (mac_id, mac_uuid, mac_name, mac_code, mac_location, latitude, longitude, start_date,
            end_date, crop, note, created_at, updated_at, my_role)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(mac_id) DO UPDATE SET
            mac_uuid = excluded.mac_uuid, mac_name = excluded.mac_name, mac_code = excluded.mac_code,
            mac_location = excluded.mac_location, latitude = excluded.latitude, longitude = excluded.longitude,
            start_date = excluded.start_date, end_date = excluded.end_date, crop = excluded.crop,
            note = excluded.note, created_at = excluded.created_at, updated_at = excluded.updated_at,
            my_role = excluded.my_role",
        params![
            mac.mac_id,
            mac.mac_uuid,
            mac.mac_name,
            mac.mac_code,
            mac.mac_location,
            mac.latitude,
            mac.longitude,
            mac.start_date,
            mac.end_date,
            mac.crop,
            mac.note,
            utc_text(&mac.created_at),
            utc_text(&mac.updated_at),
            mac.my_role,
        ],
    )?;
    Ok(())
}

/// JSON as text (`fallback` for null).
fn json_text(value: &Value, fallback: &str) -> String {
    if value.is_null() {
        fallback.to_string()
    } else {
        value.to_string()
    }
}

/// A table's details, columns and dashboard (its rows are left as they are). A table of the same MAC with this title
/// in the copy (renamed on the server since) gets a stand-in title until it is pulled again.
pub fn upsert_sheet(conn: &Connection, sheet: &ServerSheet) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sheets SET title = title || ' ~' || sheet_id
          WHERE mac_id = ?1 AND sheet_id <> ?2 AND title = ?3 COLLATE NOCASE",
        params![sheet.mac_id, sheet.sheet_id, sheet.title],
    )?;
    let dashboard = sheet.dashboard.as_ref().filter(|value| !value.is_null()).map(Value::to_string);
    conn.execute(
        "INSERT INTO sheets (sheet_id, mac_id, title, heading, icon, about, template_key, columns, next_key,
            display_order, created_at, updated_at, dashboard)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(sheet_id) DO UPDATE SET
            mac_id = excluded.mac_id, title = excluded.title, heading = excluded.heading, icon = excluded.icon,
            about = excluded.about, template_key = excluded.template_key, columns = excluded.columns,
            next_key = excluded.next_key, display_order = excluded.display_order,
            created_at = excluded.created_at, updated_at = excluded.updated_at, dashboard = excluded.dashboard",
        params![
            sheet.sheet_id,
            sheet.mac_id,
            sheet.title,
            sheet.heading,
            sheet.icon,
            sheet.about,
            sheet.template_key,
            json_text(&sheet.columns, "[]"),
            sheet.next_key,
            sheet.display_order,
            utc_text(&sheet.created_at),
            utc_text(&sheet.updated_at),
            dashboard,
        ],
    )?;
    Ok(())
}

pub fn upsert_import(conn: &Connection, import: &ServerImport) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO imports (import_id, sheet_id, file_name, mode, row_count, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(import_id) DO UPDATE SET
            sheet_id = excluded.sheet_id, file_name = excluded.file_name, mode = excluded.mode,
            row_count = excluded.row_count, imported_at = excluded.imported_at",
        params![
            import.import_id,
            import.sheet_id,
            import.file_name,
            import.mode,
            import.row_count,
            utc_text(&import.imported_at),
        ],
    )?;
    Ok(())
}

/// A row as the server has it. Its import is kept only when the copy has that import (else none: the import list
/// wasn't the person's to see).
pub fn upsert_row(conn: &Connection, row: &ServerRow) -> rusqlite::Result<()> {
    let data = if row.data.is_object() { row.data.to_string() } else { "{}".to_string() };
    conn.execute(
        "INSERT INTO sheet_rows (row_id, sheet_id, position, data, import_id, created_at, updated_at, version,
            created_by, updated_by)
         VALUES (?1, ?2, ?3, ?4, (SELECT import_id FROM imports WHERE import_id = ?5 AND sheet_id = ?2),
                 ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(row_id) DO UPDATE SET
            sheet_id = excluded.sheet_id, position = excluded.position, data = excluded.data,
            import_id = excluded.import_id, created_at = excluded.created_at, updated_at = excluded.updated_at,
            version = excluded.version, created_by = excluded.created_by, updated_by = excluded.updated_by",
        params![
            row.row_id,
            row.sheet_id,
            row.position,
            data,
            row.import_id,
            utc_text(&row.created_at),
            utc_text(&row.updated_at),
            row.version,
            row.created_by_email,
            row.updated_by_email,
        ],
    )?;
    Ok(())
}

/// Replaces a MAC's copy with what the server sent, in one transaction: its details, and its tables, imports and rows
/// (those no longer sent are gone). Returns how many tables and rows it now has here.
pub fn write_farm(conn: &mut Connection, farm: &Farm) -> rusqlite::Result<(usize, usize)> {
    let mac_id = farm.mac.mac_id;
    let tx = conn.transaction()?;
    upsert_mac(&tx, &farm.mac)?;
    // Its tables go, and with them their rows and imports; the server's take their place.
    tx.execute("DELETE FROM sheets WHERE mac_id = ?1", [mac_id])?;
    let (mut sheets, mut rows) = (0, 0);
    for part in farm.sheets.iter().filter(|part| part.sheet.mac_id == mac_id) {
        let sheet_id = part.sheet.sheet_id;
        upsert_sheet(&tx, &part.sheet)?;
        sheets += 1;
        for import in part.imports.iter().filter(|import| import.sheet_id == sheet_id) {
            upsert_import(&tx, import)?;
        }
        for row in part.rows.iter().filter(|row| row.sheet_id == sheet_id) {
            upsert_row(&tx, row)?;
            rows += 1;
        }
    }
    tx.commit()?;
    Ok((sheets, rows))
}

/// The MACs in the copy.
pub fn mac_ids(conn: &Connection) -> rusqlite::Result<Vec<i64>> {
    let mut statement = conn.prepare("SELECT mac_id FROM macs ORDER BY mac_id")?;
    statement.query_map([], |row| row.get(0))?.collect()
}

/// Takes these MACs out of the copy, with their tables and rows. Returns how many there were.
pub fn remove_macs(conn: &mut Connection, mac_ids: &[i64]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let mut removed = 0;
    for mac_id in mac_ids {
        removed += tx.execute("DELETE FROM macs WHERE mac_id = ?1", [mac_id])?;
    }
    tx.commit()?;
    Ok(removed)
}

/// Clears every MAC from the copy (signed out, or signed in as someone else); the settings stay. The file is then
/// rewritten, so what was deleted isn't left in its free pages.
pub fn wipe(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(
        "DELETE FROM sheet_rows;
         DELETE FROM imports;
         DELETE FROM google_links;
         DELETE FROM sheets;
         DELETE FROM mac_access;
         DELETE FROM macs;",
    )?;
    tx.commit()?;
    let compacted = conn
        .execute_batch("VACUUM")
        .and_then(|_| conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())));
    if let Err(error) = compacted {
        eprintln!("The local copy was cleared but could not be compacted: {error}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn copy() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrate_for_tests(&mut conn);
        conn
    }

    fn mac(id: i64, code: &str, role: &str) -> ServerMac {
        serde_json::from_value(json!({
            "macId": id, "macUuid": format!("uuid-{id}"), "macName": format!("Farm {id}"), "macCode": code,
            "macLocation": "Kampong Speu", "latitude": 11.45, "longitude": 104.52,
            "startDate": "2026-01-05", "endDate": null, "crop": "chili", "note": null,
            "createdAt": "2026-11-29T03:00:00.123456Z", "updatedAt": "2026-11-30T09:30:00+07:00",
            "sheetCount": 2, "rowCount": 3, "myRole": role
        }))
        .unwrap()
    }

    fn sheet(id: i64, mac_id: i64, title: &str, order: i64) -> ServerSheet {
        serde_json::from_value(json!({
            "sheetId": id, "macId": mac_id, "title": title, "heading": "Farm work", "icon": "sprout",
            "about": "", "templateKey": "harvest",
            "columns": [
                {"key": "c1", "name": "ID", "type": "number", "auto": true},
                {"key": "c2", "name": "Plot", "type": "text", "colour": "kept as the server sent it"},
                {"key": "c3", "name": "Yield", "type": "number", "unit": "kg"}
            ],
            "nextKey": 4, "displayOrder": order, "dashboard": {"cards": [{"kind": "count"}]},
            "lastRowNumber": 2, "rowCount": 2, "googleLink": null,
            "createdAt": "2026-11-29T03:00:00Z", "updatedAt": "2026-11-29T03:05:00Z"
        }))
        .unwrap()
    }

    fn row(id: i64, sheet_id: i64, position: f64, yield_kg: &str, version: i64, import_id: Option<i64>) -> ServerRow {
        serde_json::from_value(json!({
            "rowId": id, "sheetId": sheet_id, "position": position,
            "data": {"c1": id.to_string(), "c2": "A61", "c3": yield_kg},
            "importId": import_id, "version": version,
            "createdAt": "2026-11-29T23:30:00-05:00", "updatedAt": "2026-11-30T04:31:02.5Z",
            "createdByEmail": "staff@example.test", "updatedByEmail": "admin@example.test"
        }))
        .unwrap()
    }

    fn import(id: i64, sheet_id: i64) -> ServerImport {
        serde_json::from_value(json!({
            "importId": id, "sheetId": sheet_id, "fileName": "harvest.xlsx", "mode": "append", "rowCount": 1,
            "rowsLeft": 1, "importedAt": "2026-11-29T10:00:00Z", "importedByEmail": "admin@example.test"
        }))
        .unwrap()
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn server_times_become_the_apps_utc_times() {
        assert_eq!(utc_text("2026-11-29T03:00:00Z"), "2026-11-29 03:00:00");
        assert_eq!(utc_text("2026-11-29T03:00:00.123456Z"), "2026-11-29 03:00:00");
        assert_eq!(utc_text("2026-11-30T09:30:00+07:00"), "2026-11-30 02:30:00");
        assert_eq!(utc_text("2026-11-29T23:30:00-05:00"), "2026-11-30 04:30:00");
        assert_eq!(utc_text("2026-03-01T00:15:00+0100"), "2026-02-28 23:15:00");
        assert_eq!(utc_text("2024-03-01T00:15:00+01"), "2024-02-29 23:15:00", "a leap year");
        assert_eq!(utc_text("2026-12-31T23:59:59.999-00:30"), "2027-01-01 00:29:59");
        assert_eq!(utc_text("1969-12-31T23:59:59Z"), "1969-12-31 23:59:59");
        assert_eq!(utc_text("2026-11-29 03:00:00"), "2026-11-29 03:00:00", "already the app's");
        // Not a time: kept as it came, without its T.
        assert_eq!(utc_text("2026-11-29T03:00"), "2026-11-29 03:00");
        assert_eq!(utc_text("yesterday"), "yesterday");
        assert_eq!(epoch_seconds("2026-13-01T00:00:00Z"), None);
        assert_eq!(epoch_seconds("2026-11-29T03:00:00+7"), None);
        // Round trip over a long span of days.
        for days in (-700_000..800_000).step_by(997) {
            let text = format_utc(days * 86_400 + 3_723);
            assert_eq!(epoch_seconds(&text), Some(days * 86_400 + 3_723), "{text}");
        }
        let now = now_text();
        assert_eq!(now.len(), 19);
        assert!(epoch_seconds(&now).is_some());
    }

    #[test]
    fn a_pull_replaces_a_farms_copy_with_the_servers() {
        let mut conn = copy();
        let first = Farm {
            mac: mac(7, "MAC-007", "farm_staff"),
            sheets: vec![
                FarmSheet {
                    sheet: sheet(70, 7, "Harvest", 1),
                    rows: vec![row(700, 70, 1.0, "4.5", 1, Some(90)), row(701, 70, 2.0, "3", 2, None)],
                    imports: vec![import(90, 70)],
                },
                FarmSheet { sheet: sheet(71, 7, "Zones", 2), rows: vec![row(710, 71, 1.0, "1", 1, None)], imports: vec![] },
            ],
        };
        assert_eq!(write_farm(&mut conn, &first).unwrap(), (2, 3));
        assert_eq!(count(&conn, "SELECT import_id FROM sheet_rows WHERE row_id = 700"), 90);

        // The server since: Zones deleted, row 701 deleted, row 700 changed, a new row and table, the farm renamed.
        let mut renamed = mac(7, "MAC-007", "manager");
        renamed.mac_name = "Farm seven".into();
        let second = Farm {
            mac: renamed,
            sheets: vec![
                FarmSheet {
                    sheet: sheet(70, 7, "Harvest", 2),
                    rows: vec![row(700, 70, 1.0, "5.25", 3, Some(90)), row(702, 70, 3.0, "2", 1, None)],
                    imports: vec![import(90, 70)],
                },
                FarmSheet { sheet: sheet(72, 7, "Nursery", 1), rows: vec![], imports: vec![] },
            ],
        };
        assert_eq!(write_farm(&mut conn, &second).unwrap(), (2, 2));

        let mac = crate::db::macs::load_mac(&conn, 7).unwrap();
        assert_eq!(mac.mac_name, "Farm seven");
        assert_eq!(mac.my_role.as_deref(), Some("manager"));
        assert_eq!((mac.sheet_count, mac.row_count), (2, 2));
        assert_eq!(mac.created_at, "2026-11-29 03:00:00");
        assert_eq!(mac.updated_at, "2026-11-30 02:30:00");
        let sheets = crate::db::sheets::load_sheets(&conn, 7).unwrap();
        let titles: Vec<&str> = sheets.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(titles, ["Nursery", "Harvest"], "in the server's order");
        // The columns as the server sent them (a property the app doesn't know included), and the dashboard.
        let stored: String = conn.query_row("SELECT columns FROM sheets WHERE sheet_id = 70", [], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&stored).unwrap(), second.sheets[0].sheet.columns);
        assert_eq!(sheets[1].columns.len(), 3);
        assert_eq!(sheets[1].dashboard, Some(json!({"cards": [{"kind": "count"}]})));
        let next_key: i64 = conn.query_row("SELECT next_key FROM sheets WHERE sheet_id = 70", [], |r| r.get(0)).unwrap();
        assert_eq!(next_key, 4);
        let rows = crate::db::rows::load_rows(&conn, 70).unwrap();
        let ids: Vec<i64> = rows.iter().map(|r| r.row_id).collect();
        assert_eq!(ids, [700, 702]);
        assert_eq!(rows[0].data.get("c3"), Some(&json!("5.25")));
        assert_eq!(rows[0].version, 3);
        assert_eq!(rows[0].import_id, Some(90));
        assert_eq!(rows[0].created_by.as_deref(), Some("staff@example.test"));
        assert_eq!(rows[0].updated_by.as_deref(), Some("admin@example.test"));
        assert_eq!(rows[0].created_at, "2026-11-30 04:30:00");
        assert_eq!(rows[0].updated_at, "2026-11-30 04:31:02");
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sheet_rows WHERE sheet_id = 71"), 0);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sheets"), 2);
    }

    #[test]
    fn a_table_without_imports_keeps_its_rows_with_no_import() {
        let mut conn = copy();
        // Farm staff, say: the rows name an import whose record wasn't theirs to see (403/404), so none came.
        let farm = Farm {
            mac: mac(3, "MAC-003", "farm_staff"),
            sheets: vec![FarmSheet {
                sheet: sheet(30, 3, "Harvest", 1),
                rows: vec![row(300, 30, 1.0, "1", 1, Some(55)), row(301, 30, 2.0, "2", 1, None)],
                imports: vec![],
            }],
        };
        assert_eq!(write_farm(&mut conn, &farm).unwrap(), (1, 2));
        let rows = crate::db::rows::load_rows(&conn, 30).unwrap();
        assert!(rows.iter().all(|row| row.import_id.is_none()));
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM imports"), 0);
        // A visitor or developer: the farm, no tables.
        let farm = Farm { mac: mac(4, "MAC-004", "visitor"), sheets: vec![] };
        assert_eq!(write_farm(&mut conn, &farm).unwrap(), (0, 0));
        assert_eq!(crate::db::macs::load_mac(&conn, 4).unwrap().sheet_count, 0);
    }

    #[test]
    fn farms_no_longer_listed_are_removed_with_everything_in_them() {
        let mut conn = copy();
        for (id, code) in [(1, "MAC-001"), (2, "MAC-002")] {
            let farm = Farm {
                mac: mac(id, code, "admin"),
                sheets: vec![FarmSheet {
                    sheet: sheet(id * 10, id, "Harvest", 1),
                    rows: vec![row(id * 100, id * 10, 1.0, "1", 1, Some(id * 1000))],
                    imports: vec![import(id * 1000, id * 10)],
                }],
            };
            write_farm(&mut conn, &farm).unwrap();
        }
        assert_eq!(mac_ids(&conn).unwrap(), [1, 2]);
        assert_eq!(remove_macs(&mut conn, &[1, 99]).unwrap(), 1);
        assert_eq!(mac_ids(&conn).unwrap(), [2]);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sheets"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sheet_rows"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM imports"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sheet_rows WHERE sheet_id = 10"), 0);
    }

    #[test]
    fn codes_moved_between_farms_on_the_server_do_not_clash_here() {
        let mut conn = copy();
        write_farm(&mut conn, &Farm { mac: mac(1, "MAC-A", "admin"), sheets: vec![] }).unwrap();
        write_farm(&mut conn, &Farm { mac: mac(2, "MAC-B", "admin"), sheets: vec![] }).unwrap();
        // The server swapped their codes; farm 2 comes first.
        write_farm(&mut conn, &Farm { mac: mac(2, "mac-a", "admin"), sheets: vec![] }).unwrap();
        write_farm(&mut conn, &Farm { mac: mac(1, "MAC-B", "admin"), sheets: vec![] }).unwrap();
        let code = |id: i64| crate::db::macs::load_mac(&conn, id).unwrap().mac_code;
        assert_eq!((code(1), code(2)), ("MAC-B".to_string(), "mac-a".to_string()));
    }

    #[test]
    fn a_changed_row_or_table_is_written_on_its_own() {
        let mut conn = copy();
        let farm = Farm {
            mac: mac(5, "MAC-005", "admin"),
            sheets: vec![FarmSheet { sheet: sheet(50, 5, "Harvest", 1), rows: vec![row(500, 50, 1.0, "1", 1, None)], imports: vec![] }],
        };
        write_farm(&mut conn, &farm).unwrap();
        upsert_row(&conn, &row(500, 50, 1.0, "9", 2, None)).unwrap();
        upsert_row(&conn, &row(501, 50, 2.0, "8", 1, None)).unwrap();
        let rows = crate::db::rows::load_rows(&conn, 50).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].version, rows[0].data.get("c3")), (2, Some(&json!("9"))));
        let mut renamed = sheet(50, 5, "Harvest 2026", 1);
        renamed.dashboard = None;
        upsert_sheet(&conn, &renamed).unwrap();
        let stored = crate::db::sheets::load_sheet(&conn, 50).unwrap();
        assert_eq!((stored.title.as_str(), stored.dashboard.clone()), ("Harvest 2026", None));
        assert_eq!(stored.row_count, 2, "its rows stay");
    }

    #[test]
    fn the_new_fields_reach_the_screens_in_camel_case() {
        let mut conn = copy();
        let farm = Farm {
            mac: mac(8, "MAC-008", "farm_staff"),
            sheets: vec![FarmSheet { sheet: sheet(80, 8, "Harvest", 1), rows: vec![row(800, 80, 1.0, "1", 4, None)], imports: vec![] }],
        };
        write_farm(&mut conn, &farm).unwrap();
        let mac = serde_json::to_value(crate::db::macs::load_mac(&conn, 8).unwrap()).unwrap();
        assert_eq!(mac["myRole"], json!("farm_staff"));
        assert!(mac.get("my_role").is_none());
        let row = serde_json::to_value(&crate::db::rows::load_rows(&conn, 80).unwrap()[0]).unwrap();
        assert_eq!(row["version"], json!(4));
        assert_eq!(row["createdBy"], json!("staff@example.test"));
        assert_eq!(row["updatedBy"], json!("admin@example.test"));
        assert_eq!(row["createdAt"], json!("2026-11-30 04:30:00"));
        // A row from the desktop era: no authors.
        conn.execute("UPDATE sheet_rows SET created_by = NULL, updated_by = NULL", []).unwrap();
        let row = serde_json::to_value(&crate::db::rows::load_rows(&conn, 80).unwrap()[0]).unwrap();
        assert_eq!((row["createdBy"].clone(), row["updatedBy"].clone()), (Value::Null, Value::Null));
    }

    #[test]
    fn a_wipe_clears_every_farm_and_keeps_the_settings() {
        let path = std::env::temp_dir().join(format!("ukmac-copy-test-{}.db", uuid::Uuid::new_v4()));
        let mut conn = crate::db::open_server(&path).unwrap();
        let farm = Farm {
            mac: mac(9, "MAC-009", "admin"),
            sheets: vec![FarmSheet { sheet: sheet(90, 9, "Harvest", 1), rows: vec![row(900, 90, 1.0, "1", 1, Some(91))], imports: vec![import(91, 90)] }],
        };
        write_farm(&mut conn, &farm).unwrap();
        conn.execute("INSERT INTO settings (key, value) VALUES ('theme', 'dark')", []).unwrap();
        wipe(&mut conn).unwrap();
        for table in ["macs", "sheets", "sheet_rows", "imports", "google_links", "mac_access"] {
            assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM {table}")), 0, "{table}");
        }
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM settings WHERE key = 'theme'"), 1);
        drop(conn);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }
}
