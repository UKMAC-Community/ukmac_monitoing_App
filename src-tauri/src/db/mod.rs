//! The local database: one SQLite file in the app's data folder
//! (`~/Library/Application Support/com.ukmac.monitoring/`). The server version (branch `server_main`)
//! keeps its copy of what the server lets the signed-in person see in `server.db` (`open_server`);
//! the Google version's `ukmac.db` (`open`) is never opened by it.
//!
//! A MAC (farm), its tables and their rows all live here. A table is sheet-like — its columns are a JSON list on the table,
//! a row's cells a JSON object keyed by column key (`c1`, `c2`, …; a key is
//! never given twice, so renaming or moving a column keeps its data).
//!
//! The queries the commands share live beside it: `macs`, `sheets`, `rows`, and `ids` (automatic row numbers).

pub mod copy;
pub mod ids;
pub mod macs;
pub mod rows;
pub mod sheets;
pub mod upgrade;

#[cfg(test)]
mod query_tests;

use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;

/// The database the commands share, opened once at start-up (and where its file is, for backups).
pub struct Db {
    pub conn: Mutex<Connection>,
    pub path: std::path::PathBuf,
}

/// Each entry moves the database up one version (`PRAGMA user_version`).
const MIGRATIONS: &[&str] = &[
    // 1: MACs, their tables, rows, imports, settings.
    r#"
    CREATE TABLE macs (
        mac_id        INTEGER PRIMARY KEY AUTOINCREMENT,
        mac_uuid      TEXT NOT NULL UNIQUE,
        mac_name      TEXT NOT NULL,
        mac_code      TEXT NOT NULL UNIQUE COLLATE NOCASE,
        mac_location  TEXT,
        latitude      REAL,
        longitude     REAL,
        start_date    TEXT,
        end_date      TEXT,
        crop          TEXT NOT NULL DEFAULT 'chili',
        note          TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE sheets (
        sheet_id      INTEGER PRIMARY KEY AUTOINCREMENT,
        mac_id        INTEGER NOT NULL REFERENCES macs(mac_id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        heading       TEXT NOT NULL DEFAULT 'My tables',
        icon          TEXT,
        about         TEXT NOT NULL DEFAULT '',
        template_key  TEXT,
        columns       TEXT NOT NULL DEFAULT '[]',
        next_key      INTEGER NOT NULL DEFAULT 1,
        display_order INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX ux_sheets_mac_title ON sheets(mac_id, title COLLATE NOCASE);

    CREATE TABLE imports (
        import_id     INTEGER PRIMARY KEY AUTOINCREMENT,
        sheet_id      INTEGER NOT NULL REFERENCES sheets(sheet_id) ON DELETE CASCADE,
        file_name     TEXT NOT NULL,
        mode          TEXT NOT NULL DEFAULT 'append',
        row_count     INTEGER NOT NULL DEFAULT 0,
        imported_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE sheet_rows (
        row_id        INTEGER PRIMARY KEY AUTOINCREMENT,
        sheet_id      INTEGER NOT NULL REFERENCES sheets(sheet_id) ON DELETE CASCADE,
        position      REAL NOT NULL,
        data          TEXT NOT NULL DEFAULT '{}',
        import_id     INTEGER REFERENCES imports(import_id) ON DELETE SET NULL,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX ix_sheet_rows_sheet ON sheet_rows(sheet_id, position);
    CREATE INDEX ix_sheet_rows_import ON sheet_rows(import_id);

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // 2: a table's dashboard (its KPI cards, charts and summaries; null: the suggested ones).
    r#"
    ALTER TABLE sheets ADD COLUMN dashboard TEXT;
    "#,
    // 3: a table kept in step with a tab of a Google Sheet (services/links.rs).
    r#"
    CREATE TABLE google_links (
        link_id           INTEGER PRIMARY KEY AUTOINCREMENT,
        sheet_id          INTEGER NOT NULL UNIQUE REFERENCES sheets(sheet_id) ON DELETE CASCADE,
        spreadsheet_id    TEXT NOT NULL,
        spreadsheet_title TEXT NOT NULL,
        tab_title         TEXT NOT NULL,
        header_map        TEXT NOT NULL DEFAULT '{}',
        last_synced_at    TEXT,
        last_row_count    INTEGER NOT NULL DEFAULT 0,
        created_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );
    "#,
    // 4: where a linked tab's column names and data are, when the person said (null: found as before).
    r#"
    ALTER TABLE google_links ADD COLUMN layout TEXT;
    "#,
    // 5: which Google accounts have which MAC (services/access.rs): a MAC shows only for them.
    r#"
    CREATE TABLE mac_access (
        mac_id     INTEGER NOT NULL REFERENCES macs(mac_id) ON DELETE CASCADE,
        email      TEXT NOT NULL,
        granted_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (mac_id, email)
    );
    CREATE INDEX ix_mac_access_email ON mac_access(email);
    "#,
    // 6: who a table's Google link comes from: null, a Google Sheet it is read from; 'app', the sheet this app made
    // from the table when a MAC file was saved, which this computer writes (never reads).
    r#"
    ALTER TABLE google_links ADD COLUMN origin TEXT;
    "#,
    // 7: the server version's copy (services/server.rs): a row's version on the server and who entered and last changed it
    // (emails), and the signed-in person's role in each MAC.
    r#"
    ALTER TABLE sheet_rows ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE sheet_rows ADD COLUMN created_by TEXT;
    ALTER TABLE sheet_rows ADD COLUMN updated_by TEXT;
    ALTER TABLE macs ADD COLUMN my_role TEXT;
    "#,
];

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )?;
    Ok(conn)
}

/// The server version's local copy (`server.db`): the schema only. The server owns the tables' structure and
/// numbers the IDs, so nothing here brings tables up to date or numbers rows (what `open` does for `ukmac.db`).
pub fn open_server(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = connect(path)?;
    migrate(&mut conn)?;
    Ok(conn)
}

/// The Google version's `ukmac.db` (branch `main`). The server version never opens it; kept so merges from `main` stay easy.
#[cfg_attr(not(test), allow(dead_code))]
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = connect(path)?;
    migrate(&mut conn)?;
    // Tables made by an earlier version take the template's new columns, their Google links matched to them (once per update).
    // It never keeps the app from opening (the updater lives in the app): what fails is rolled back and tried at the next start.
    if let Err(error) = upgrade::run(&mut conn) {
        eprintln!("The tables could not be brought up to date this time: {error}");
    }
    // Once: tables read from Google, whose IDs went up at every re-read, are numbered 1, 2, 3….
    if let Err(error) = ids::renumber_read_tables(&mut conn) {
        eprintln!("The tables read from Google could not be numbered afresh this time: {error}");
    }
    // A table that gained an ID column since the app last ran has its rows numbered.
    crate::db::ids::fill_all(&mut conn)?;
    Ok(conn)
}

fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    for (index, sql) in MIGRATIONS.iter().enumerate() {
        let target = index as i64 + 1;
        if version >= target {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute_batch(&format!("PRAGMA user_version = {target}"))?;
        tx.commit()?;
    }
    Ok(())
}

/// A database as `open` leaves it, in memory, for tests.
#[cfg(test)]
pub(crate) fn migrate_for_tests(conn: &mut Connection) {
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    migrate(conn).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database saved by the version before the layout column: its link is kept, and reads with no layout.
    #[test]
    fn a_link_saved_before_layouts_is_kept_and_has_none() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for sql in &MIGRATIONS[..3] {
            conn.execute_batch(sql).unwrap();
        }
        conn.execute_batch("PRAGMA user_version = 3").unwrap();
        conn.execute_batch(
            "INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'MAC-001', 'MAC-001');
             INSERT INTO sheets (mac_id, title) VALUES (1, 'Zones');
             INSERT INTO google_links (sheet_id, spreadsheet_id, spreadsheet_title, tab_title, header_map)
             VALUES (1, '1AbC', 'Chili farm', 'Zones', '{\"plot\":\"c1\"}');",
        )
        .unwrap();

        migrate(&mut conn).unwrap();

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);
        let (tab, layout): (String, Option<String>) = conn
            .query_row(
                "SELECT tab_title, layout FROM google_links WHERE sheet_id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(tab, "Zones");
        assert_eq!(layout, None);
    }
}
