//! UKMAC Dev: a second copy of the app beside UKMAC, built from the code on this computer (`npm run app:dev`, which adds
//! `src-tauri/tauri.dev.conf.json`). It has its own name, app id and data folder, so the two run side by side. It starts from a
//! copy of UKMAC's data and never updates itself: an update is the released UKMAC, which would take its place.

use std::path::Path;

use rusqlite::{Connection, OpenFlags};

/// UKMAC Dev's app id ends so (UKMAC's is `com.ukmac.monitoring`, Dev's `com.ukmac.monitoring.dev`).
const DEV_SUFFIX: &str = ".dev";

/// This app is UKMAC Dev (by its app id).
pub fn is_dev(identifier: &str) -> bool {
    identifier.ends_with(DEV_SUFFIX)
}

/// The app id of the UKMAC that Dev was copied from.
pub fn main_identifier(identifier: &str) -> &str {
    identifier.strip_suffix(DEV_SUFFIX).unwrap_or(identifier)
}

/// Files kept beside the database that come along: Google sign-in and the AI connection.
const BESIDE: [&str; 2] = ["google.json", "ai.json"];

/// Dev's first start: UKMAC's database, Google sign-in and AI connection are copied into Dev's folder, so Dev opens on the same
/// farms. Only when Dev has no database yet; after that neither touches the other's data. The database is copied whole and at one
/// moment, even while UKMAC is open and writing. The Power BI file stays UKMAC's: Dev's copy does not keep it up to date.
/// Not copied: the local assistant's model (over a gigabyte), UKMAC's packages of screens from UI-only updates, and backups.
/// True when it copied.
pub fn seed_from_main(dev: &Path, main: &Path) -> Result<bool, String> {
    let target = dev.join("ukmac.db");
    let source = main.join("ukmac.db");
    if target.exists() || !source.exists() {
        return Ok(false);
    }
    std::fs::create_dir_all(dev).map_err(|e| e.to_string())?;
    // Copied under another name first: a copy cut short is never opened as Dev's database.
    let part = dev.join("ukmac.db.part");
    let _ = std::fs::remove_file(&part);
    {
        let from = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| e.to_string())?;
        from.execute("VACUUM INTO ?1", [part.to_string_lossy()]).map_err(|e| e.to_string())?;
    }
    {
        let copy = Connection::open(&part).map_err(|e| e.to_string())?;
        copy.execute("UPDATE settings SET value = 'false' WHERE key = 'powerbi.auto'", []).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
    for name in BESIDE {
        let from = main.join(name);
        // `copy` keeps the file's permissions: the Google tokens stay readable by this account only.
        if from.is_file() {
            std::fs::copy(&from, dev.join(name)).map_err(|e| e.to_string())?;
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("ukmac-edition-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn main_db(main: &Path) -> Connection {
        let conn = Connection::open(main.join("ukmac.db")).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE macs (mac_id INTEGER PRIMARY KEY, name TEXT);
             INSERT INTO settings VALUES ('powerbi.auto', 'true'), ('powerbi.path', '/farm/Power BI.xlsx'), ('theme', 'soft');
             INSERT INTO macs (name) VALUES ('Pursat'), ('Stung Treng');",
        )
        .unwrap();
        conn
    }

    #[test]
    fn knows_dev_by_its_app_id() {
        assert!(is_dev("com.ukmac.monitoring.dev"));
        assert!(!is_dev("com.ukmac.monitoring"));
        assert_eq!(main_identifier("com.ukmac.monitoring.dev"), "com.ukmac.monitoring");
        assert_eq!(main_identifier("com.ukmac.monitoring"), "com.ukmac.monitoring");
    }

    #[test]
    fn copies_ukmac_while_it_is_open_and_leaves_its_power_bi_file_to_it() {
        let (main, dev) = (folder("main"), folder("dev"));
        // UKMAC is open: its last write is still in the WAL file.
        let open = main_db(&main);
        open.execute("INSERT INTO macs (name) VALUES ('Kampot')", []).unwrap();
        std::fs::write(main.join("google.json"), "{\"email\":\"farm@example.com\"}").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(main.join("google.json"), std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::create_dir_all(main.join("ui").join("0.1.18")).unwrap();

        assert!(seed_from_main(&dev, &main).unwrap());

        let copy = Connection::open(dev.join("ukmac.db")).unwrap();
        let macs: i64 = copy.query_row("SELECT count(*) FROM macs", [], |row| row.get(0)).unwrap();
        assert_eq!(macs, 3);
        let auto: String = copy.query_row("SELECT value FROM settings WHERE key = 'powerbi.auto'", [], |row| row.get(0)).unwrap();
        assert_eq!(auto, "false");
        let theme: String = copy.query_row("SELECT value FROM settings WHERE key = 'theme'", [], |row| row.get(0)).unwrap();
        assert_eq!(theme, "soft");
        assert_eq!(std::fs::read_to_string(dev.join("google.json")).unwrap(), "{\"email\":\"farm@example.com\"}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dev.join("google.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(!dev.join("ai.json").exists());
        assert!(!dev.join("ui").exists());
        assert!(!dev.join("ukmac.db.part").exists());
        // UKMAC's own file is as it was.
        let auto: String = open.query_row("SELECT value FROM settings WHERE key = 'powerbi.auto'", [], |row| row.get(0)).unwrap();
        assert_eq!(auto, "true");
    }

    #[test]
    fn copies_only_once_and_only_what_there_is() {
        let (main, dev) = (folder("main"), folder("dev"));
        // Nothing to copy yet.
        assert!(!seed_from_main(&dev, &main).unwrap());
        drop(main_db(&main));
        assert!(seed_from_main(&dev, &main).unwrap());
        // Dev's own changes are never overwritten by UKMAC's again.
        Connection::open(dev.join("ukmac.db")).unwrap().execute("DELETE FROM macs", []).unwrap();
        assert!(!seed_from_main(&dev, &main).unwrap());
        let macs: i64 = Connection::open(dev.join("ukmac.db")).unwrap().query_row("SELECT count(*) FROM macs", [], |row| row.get(0)).unwrap();
        assert_eq!(macs, 0);
    }
}
