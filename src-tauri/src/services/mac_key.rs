//! A MAC as one text key: what a link file holds (the tables, and the Google Sheet and tab each one points at, with
//! which column is which), compressed and sealed into a single line to copy and paste. **No data is in it**: like the
//! link file, the data is read from Google, which decides who may read it.
//!
//! To keep the key short, a table whose columns are exactly the template's leaves them out (they are the biggest part of a file, and
//! the receiving app has the same template): only its Google link and which header is which column travel. A table the person
//! changed keeps its columns.
//!
//! The text is encrypted (ChaCha20-Poly1305, a fresh nonce each time) so it can't be read or edited as it travels. The
//! cipher key is built into the app, because the key has to open on any computer with the app; what really keeps a
//! farm's data private is Google: an account that can't open the sheets the key points at gets nothing from it (the
//! app checks that before it adds or shows anything of it).

use std::io::{Read, Write};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use sha2::{Digest, Sha256};

use crate::error::CmdResult;
use crate::services::mac_file::{FileSheet, MacFile, check_header};
use crate::services::template;

/// What every key starts with: says what it is, and which way it is sealed.
pub const PREFIX: &str = "UKMAC2-";
/// Keys made before the columns were left out still open.
const OLD_PREFIX: &str = "UKMAC1-";
/// A key that decodes to more than this is not one of ours.
const MAX_JSON: u64 = 16 * 1024 * 1024;
const WRONG_KEY: &str = "That isn't a MAC key from UKMAC Monitoring, or part of it is missing. Copy the whole key again.";

fn cipher() -> ChaCha20Poly1305 {
    let digest = Sha256::digest(b"ukmac-monitoring/mac-key/v1/7c1d0e5a-4b2f-4f0e-9a43-2f5b6d8e91c3");
    ChaCha20Poly1305::new_from_slice(&digest).expect("a SHA-256 digest is the cipher's key size")
}

/// The columns a table made from this template has now, with no keys, and a fingerprint of them.
fn fresh(template_key: &str) -> Option<(Vec<crate::models::Column>, String)> {
    let (columns, _) = template::columns_and_retired(template_key);
    if columns.is_empty() {
        return None;
    }
    let blank: Vec<crate::models::Column> = columns.into_iter().map(|mut column| { column.key = String::new(); column }).collect();
    let digest = Sha256::digest(serde_json::to_vec(&blank).ok()?);
    Some((blank, digest[..6].iter().map(|byte| format!("{byte:02x}")).collect()))
}

/// Leaves out the columns of each table that has exactly its template's, keeping each one's key.
fn shrink(file: &mut MacFile) {
    for sheet in &mut file.sheets {
        let Some(key) = sheet.template_key.clone() else { continue };
        let Some((columns, fingerprint)) = fresh(&key) else { continue };
        let blanked: Vec<crate::models::Column> = sheet.columns.iter().cloned().map(|mut column| { column.key = String::new(); column }).collect();
        if serde_json::to_value(&columns).ok() == serde_json::to_value(&blanked).ok() {
            sheet.column_keys = sheet.columns.iter().map(|column| column.key.clone()).collect();
            sheet.columns = Vec::new();
            sheet.columns_from_template = Some(fingerprint);
        }
    }
}

/// Puts back the columns that were left out, or refuses a key made with a template this app doesn't have.
fn restore(sheet: &mut FileSheet) -> CmdResult<()> {
    let Some(want) = sheet.columns_from_template.take() else { return Ok(()) };
    let key = sheet.template_key.clone().unwrap_or_default();
    match fresh(&key) {
        Some((mut columns, have)) if have == want && columns.len() == sheet.column_keys.len() => {
            for (column, key) in columns.iter_mut().zip(sheet.column_keys.drain(..)) {
                column.key = key;
            }
            sheet.columns = columns;
            Ok(())
        }
        _ => Err("This key was made with a different version of UKMAC Monitioing. Update the app (Settings → Updates) on both computers, then copy the key again.".replace("Monitioing", "Monitoring")),
    }
}

/// The MAC as a key.
pub fn encode(mut file: MacFile) -> CmdResult<String> {
    shrink(&mut file);
    let json = serde_json::to_vec(&file).map_err(|error| error.to_string())?;
    let mut packed = DeflateEncoder::new(Vec::new(), Compression::best());
    packed.write_all(&json).map_err(|error| error.to_string())?;
    let packed = packed.finish().map_err(|error| error.to_string())?;
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|error| error.to_string())?;
    let sealed = cipher()
        .encrypt(&Nonce::from(nonce), packed.as_slice())
        .map_err(|_| "The key could not be made.".to_string())?;
    let mut bytes = nonce.to_vec();
    bytes.extend(sealed);
    Ok(format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(bytes)))
}

/// The MAC in a key (as pasted: spaces and line breaks in it are ignored).
pub fn decode(text: &str) -> CmdResult<MacFile> {
    let compact: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let body = compact.strip_prefix(PREFIX).or_else(|| compact.strip_prefix(OLD_PREFIX)).ok_or_else(|| WRONG_KEY.to_string())?;
    let bytes = URL_SAFE_NO_PAD.decode(body).map_err(|_| WRONG_KEY.to_string())?;
    if bytes.len() < 12 + 16 {
        return Err(WRONG_KEY.into());
    }
    let (nonce, sealed) = bytes.split_at(12);
    let nonce = Nonce::try_from(nonce).map_err(|_| WRONG_KEY.to_string())?;
    let packed = cipher().decrypt(&nonce, sealed).map_err(|_| WRONG_KEY.to_string())?;
    let mut json = Vec::new();
    DeflateDecoder::new(packed.as_slice())
        .take(MAX_JSON)
        .read_to_end(&mut json)
        .map_err(|_| WRONG_KEY.to_string())?;
    let mut file: MacFile = serde_json::from_slice(&json).map_err(|_| WRONG_KEY.to_string())?;
    check_header(&file)?;
    for sheet in &mut file.sheets {
        restore(sheet)?;
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::mac_file::{FileMac, MacFile, FORMAT, VERSION};

    fn file() -> MacFile {
        MacFile {
            format: FORMAT.into(),
            version: VERSION,
            exported_at: "2026-11-20".into(),
            app: "test".into(),
            links_only: true,
            mac: FileMac {
                uuid: "u-1".into(),
                name: "Pursat".into(),
                code: "MAC-001".into(),
                location: None,
                latitude: None,
                longitude: None,
                start_date: None,
                end_date: None,
                crop: "chili".into(),
                note: None,
            },
            sheets: vec![],
        }
    }

    #[test]
    fn a_key_opens_to_the_same_mac() {
        let key = encode(file()).unwrap();
        assert!(key.starts_with(PREFIX));
        assert!(!key.contains(char::is_whitespace));
        assert!(!key.contains("Pursat"), "the key must not be readable");
        let back = decode(&key).unwrap();
        assert_eq!(back.mac.name, "Pursat");
        assert_eq!(back.mac.uuid, "u-1");
        assert!(back.links_only);
    }

    fn harvest_sheet(keys: &[&str]) -> crate::services::mac_file::FileSheet {
        let (columns, _) = fresh("harvest").expect("the harvest template");
        assert_eq!(columns.len(), keys.len());
        let columns = columns.into_iter().zip(keys).map(|(mut column, key)| { column.key = (*key).to_string(); column }).collect();
        crate::services::mac_file::FileSheet {
            title: "Harvest".into(),
            heading: String::new(),
            icon: None,
            about: String::new(),
            template_key: Some("harvest".into()),
            columns,
            columns_from_template: None,
            column_keys: Vec::new(),
            next_key: 40,
            display_order: 0,
            dashboard: None,
            rows: Vec::new(),
            google_link: None,
            settings: Default::default(),
        }
    }

    #[test]
    fn a_table_with_its_templates_columns_travels_without_them_and_gets_them_back_with_its_own_keys() {
        let (columns, _) = fresh("harvest").unwrap();
        let keys: Vec<String> = (0..columns.len()).map(|index| format!("c{}", index * 3 + 4)).collect();
        let key_refs: Vec<&str> = keys.iter().map(String::as_str).collect();
        let mut with = file();
        with.sheets = vec![harvest_sheet(&key_refs)];
        let mut without = file();
        without.sheets = vec![harvest_sheet(&key_refs)];
        // Made as it is, the key is shorter than the same MAC with the columns left in (they are removed only by `encode`).
        let long = serde_json::to_vec(&with).unwrap().len();
        let mut shrunk = without;
        shrink(&mut shrunk);
        assert!(shrunk.sheets[0].columns.is_empty());
        assert_eq!(shrunk.sheets[0].column_keys, keys);
        assert!(serde_json::to_vec(&shrunk).unwrap().len() < long / 2);
        let back = decode(&encode(with).unwrap()).unwrap();
        let sheet = &back.sheets[0];
        assert_eq!(sheet.columns.iter().map(|column| column.key.clone()).collect::<Vec<_>>(), keys);
        assert_eq!(sheet.columns[0].name, fresh("harvest").unwrap().0[0].name);
        assert!(sheet.columns_from_template.is_none() && sheet.column_keys.is_empty());
    }

    #[test]
    fn a_table_changed_from_its_template_keeps_its_columns() {
        let (columns, _) = fresh("harvest").unwrap();
        let keys: Vec<String> = (1..=columns.len()).map(|index| format!("c{index}")).collect();
        let key_refs: Vec<&str> = keys.iter().map(String::as_str).collect();
        let mut sheet = harvest_sheet(&key_refs);
        sheet.columns[1].name = "Renamed by the farm".into();
        let mut changed = file();
        changed.sheets = vec![sheet];
        let back = decode(&encode(changed).unwrap()).unwrap();
        assert_eq!(back.sheets[0].columns[1].name, "Renamed by the farm");
    }

    #[test]
    fn a_key_made_with_another_template_is_refused_with_a_way_out() {
        let mut sheet = harvest_sheet(&["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"][..fresh("harvest").unwrap().0.len().min(8)]);
        sheet.columns_from_template = Some("000000000000".into());
        sheet.column_keys = vec!["c1".into()];
        assert!(restore(&mut sheet).unwrap_err().contains("different version"));
    }

    #[test]
    fn a_key_made_before_the_columns_were_left_out_still_opens() {
        let key = encode(file()).unwrap();
        let old = format!("UKMAC1-{}", &key[PREFIX.len()..]);
        assert_eq!(decode(&old).unwrap().mac.name, "Pursat");
    }

    #[test]
    fn pasted_with_line_breaks_and_spaces_still_opens() {
        let key = encode(file()).unwrap();
        let broken = format!("  {}\n{}  \n", &key[..20], &key[20..]);
        assert_eq!(decode(&broken).unwrap().mac.code, "MAC-001");
    }

    #[test]
    fn two_keys_of_one_mac_differ() {
        assert_ne!(encode(file()).unwrap(), encode(file()).unwrap());
    }

    #[test]
    fn a_cut_or_changed_key_is_refused() {
        let key = encode(file()).unwrap();
        assert!(decode(&key[..key.len() - 4]).is_err());
        let mut changed: Vec<char> = key.chars().collect();
        let at = changed.len() - 10;
        changed[at] = if changed[at] == 'A' { 'B' } else { 'A' };
        assert!(decode(&changed.into_iter().collect::<String>()).is_err());
        assert!(decode("hello").is_err());
        assert!(decode("").is_err());
        assert!(decode(&format!("{PREFIX}abc")).is_err());
    }

    /// Run by hand with UKMAC_DB set to a copy of a real database: the key of its first MAC, how long it is, and that it opens to the same tables.
    #[test]
    #[ignore]
    fn a_real_mac_makes_a_short_key_that_opens_to_the_same_tables() {
        let path = std::env::var("UKMAC_DB").expect("UKMAC_DB");
        let conn = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mac_id: i64 = conn.query_row("SELECT mac_id FROM macs ORDER BY mac_id LIMIT 1", [], |row| row.get(0)).unwrap();
        let original = crate::services::mac_file::build(&conn, mac_id).unwrap();
        let key = encode(crate::services::mac_file::build(&conn, mac_id).unwrap()).unwrap();
        let back = decode(&key).unwrap();
        let from_template = original.sheets.iter().zip(&back.sheets).filter(|(a, _)| a.template_key.is_some()).count();
        println!("KEY LENGTH {} characters, {} tables", key.len(), back.sheets.len());
        assert_eq!(original.sheets.len(), back.sheets.len());
        for (a, b) in original.sheets.iter().zip(&back.sheets) {
            assert_eq!(serde_json::to_value(&a.columns).unwrap(), serde_json::to_value(&b.columns).unwrap(), "{}", a.title);
            assert!(b.columns_from_template.is_none());
            assert!(b.column_keys.is_empty());
        }
        println!("{from_template} tables come from a template");
    }
}
