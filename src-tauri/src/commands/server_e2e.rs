//! End to end against a real, throwaway UKMAC server (never the live one), through the same code the commands run.
//! Ignored unless asked for:
//!
//! ```sh
//! UKMAC_TEST_SERVER=http://127.0.0.1:18082 UKMAC_TEST_ADMIN_EMAIL=… UKMAC_TEST_ADMIN_PASSWORD=… \
//!     cargo test server_e2e -- --ignored --nocapture
//! ```
//!
//! It signs in as the admin, makes a MAC from the template, pulls it, adds a row, edits it, meets a 409 and a 422,
//! deletes the row, signs out (the copy is then empty), and finally deletes the MAC it made.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{Map, Value, json};

use crate::commands::macs::{create_mac_in, delete_mac_in, update_mac_in};
use crate::commands::rows::{add_rows_to, delete_rows_in, reorder_rows_in, undo_import_in, update_cells_in};
use crate::commands::sheets::{
    create_sheet_in, delete_sheet_in, reorder_sheets_in, save_columns_in, save_dashboard_in, update_sheet_in,
};
use crate::commands::server::{pull, sign_in, sign_out};
use crate::db::Db;
use crate::models::{CellChange, Column, ImportInfo, MacInput, Row, Sheet};
use crate::services::server::ServerState;

fn setting(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("Set {name} to run the end-to-end test against a scratch server."))
}

/// A fresh copy and session in a folder of their own.
fn scratch() -> (Db, ServerState, PathBuf) {
    let dir = std::env::temp_dir().join(format!("ukmac-e2e-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("server.db");
    let conn = crate::db::open_server(&path).unwrap();
    (Db { conn: Mutex::new(conn), path }, ServerState::load(&dir), dir)
}

fn count(db: &Db, sql: &str) -> i64 {
    db.conn.lock().unwrap().query_row(sql, [], |row| row.get(0)).unwrap()
}

fn copy_row(db: &Db, row_id: i64) -> Option<Row> {
    crate::db::rows::load_rows_by_id(&db.conn.lock().unwrap(), &[row_id]).unwrap().pop()
}

/// A value the server takes for this column.
fn valid_value(column: &Column) -> Option<String> {
    match column.col_type.as_str() {
        "number" | "percentage" => Some("1".into()),
        "date" => Some("2026-11-30".into()),
        "yesno" => Some("yes".into()),
        "choice" => column.options.first().cloned(),
        "formula" => None,
        _ => Some("e2e".into()),
    }
}

#[tokio::test]
#[ignore = "needs a scratch UKMAC server: set UKMAC_TEST_SERVER, UKMAC_TEST_ADMIN_EMAIL and UKMAC_TEST_ADMIN_PASSWORD"]
async fn server_e2e_sign_in_change_rows_and_sign_out() {
    let url = setting("UKMAC_TEST_SERVER");
    let email = setting("UKMAC_TEST_ADMIN_EMAIL");
    let password = setting("UKMAC_TEST_ADMIN_PASSWORD");
    let (db, server, dir) = scratch();

    // A wrong password is refused in the server's words (one try: five would lock the account).
    let refused = sign_in(&db, &server, &url, &email, "not-the-password-1!").await.unwrap_err();
    println!("wrong password: {refused}");
    assert_eq!(refused, "Wrong email or password.");
    assert!(!server.signed_in());

    // 1. Sign in (it pulls every MAC at once).
    let status = sign_in(&db, &server, &format!("{url}/"), &email, &password).await.unwrap();
    assert!(status.signed_in);
    let account = status.account.clone().unwrap();
    assert_eq!(account.role, "admin");
    assert_eq!(account.email, email.trim().to_lowercase());
    assert_eq!(status.url.as_deref(), Some(url.trim_end_matches('/')));
    println!("signed in as user {} ({}); last pull {:?}, error {:?}", account.user_id, account.role, status.last_pull_at, status.last_error);

    // 2. A MAC with the template's tables.
    let code = format!("E2E-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let input: MacInput = serde_json::from_value(json!({
        "macName": format!("Desk end-to-end {code}"), "macCode": code, "macLocation": "  ",
        "startDate": "2026-11-01", "endDate": "", "crop": "chili", "useTemplate": true
    }))
    .unwrap();
    let mac = create_mac_in(&db, &server, input).await.unwrap();
    println!("made MAC {} ({}) with {} tables", mac.mac_id, mac.mac_code, mac.sheet_count);
    assert_eq!(mac.mac_code, code);
    assert_eq!(mac.my_role.as_deref(), Some("admin"));
    assert_eq!(mac.mac_location, None, "a blank field goes as null");
    assert!(mac.sheet_count > 0, "the template's tables were installed and pulled");

    // 3. Pull that MAC.
    let report = pull(&db, &server, Some(mac.mac_id)).await.unwrap();
    println!("pull: {report:?}");
    assert!(report.problems.is_empty(), "{:?}", report.problems);
    assert_eq!(report.macs, 1);
    assert_eq!(report.rows, 0);
    assert_eq!(count(&db, &format!("SELECT COUNT(*) FROM sheets WHERE mac_id = {}", mac.mac_id)), report.sheets as i64);
    assert!(server.status().last_pull_at.is_some() && server.status().last_error.is_none());

    // A table with a number column to type into, and a row the server takes.
    let workbook = crate::db::macs::workbook(&db.conn.lock().unwrap(), mac.mac_id).unwrap();
    let typed = |column: &Column| !column.auto && column.col_type != "formula";
    let sheet = workbook
        .sheets
        .iter()
        .map(|entry| &entry.sheet)
        .find(|sheet| sheet.columns.iter().any(|c| typed(c) && c.col_type == "number"))
        .expect("a template table with a number column")
        .clone();
    let number = sheet.columns.iter().find(|c| typed(c) && c.col_type == "number").unwrap().clone();
    let auto = sheet.columns.iter().find(|c| c.auto).map(|c| c.key.clone());
    let mut cells = Map::new();
    for column in sheet.columns.iter().filter(|c| typed(c) && (c.required || c.key == number.key)) {
        if let Some(value) = valid_value(column) {
            cells.insert(column.key.clone(), Value::String(value));
        }
    }
    if let Some(auto) = &auto {
        // Sent by mistake: the app drops it, the server numbers the row.
        cells.insert(auto.clone(), Value::String("999".into()));
    }
    println!("table {} ({}), number column {} ({})", sheet.title, sheet.sheet_id, number.name, number.key);

    // 4. Add a row.
    let added = add_rows_to(&db, &server, sheet.sheet_id, vec![cells], None, None).await.unwrap();
    assert_eq!(added.len(), 1);
    let row = &added[0];
    println!("added row {} version {} by {:?}: {:?}", row.row_id, row.version, row.created_by, row.data);
    assert_eq!(row.version, 1);
    assert_eq!(row.created_by.as_deref(), Some(account.email.as_str()));
    if let Some(auto) = &auto {
        assert_eq!(row.data.get(auto), Some(&json!("1")), "the server numbered it, not the 999 sent");
    }
    let row_id = row.row_id;

    // 5. Edit it: trimmed, and the version goes up.
    let edit = |value: &str| vec![CellChange { row_id, key: number.key.clone(), value: Some(value.to_string()), version: None }];
    let edited = update_cells_in(&db, &server, sheet.sheet_id, edit(" 12.5 ")).await.unwrap();
    assert_eq!(edited.len(), 1);
    assert_eq!(edited[0].version, 2);
    assert_eq!(edited[0].data.get(&number.key), Some(&json!("12.5")));
    assert_eq!(edited[0].updated_by.as_deref(), Some(account.email.as_str()));

    // 6. An edit made from an old version gets 409; the copy then holds the server's row.
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE sheet_rows SET version = 1, data = json_set(data, ?2, '999') WHERE row_id = ?1",
            rusqlite::params![row_id, format!("$.{}", number.key)],
        )
        .unwrap();
    let conflict = update_cells_in(&db, &server, sheet.sheet_id, edit("7")).await.unwrap_err();
    println!("409: {conflict}");
    assert!(conflict.starts_with("Row 1 was changed by someone else meanwhile"), "{conflict}");
    let held = copy_row(&db, row_id).unwrap();
    assert_eq!(held.version, 2);
    assert_eq!(held.data.get(&number.key), Some(&json!("12.5")));

    // 7. A value of the wrong kind gets 422, naming the row and the column; nothing changes.
    let invalid = update_cells_in(&db, &server, sheet.sheet_id, edit("lots")).await.unwrap_err();
    println!("422: {invalid}");
    assert!(invalid.starts_with("The server didn't accept some values:"), "{invalid}");
    assert!(invalid.contains(&format!("Row 1, {}: \"lots\" is not a number.", number.name)), "{invalid}");
    assert_eq!(copy_row(&db, row_id).unwrap().version, 2);

    // A screen older than the copy: the version it showed goes with the edit, and the server refuses it.
    let stale = vec![
        CellChange { row_id, key: number.key.clone(), value: Some("8".into()), version: Some(2) },
        CellChange { row_id, key: number.key.clone(), value: Some("9".into()), version: Some(1) },
    ];
    let conflict = update_cells_in(&db, &server, sheet.sheet_id, stale).await.unwrap_err();
    assert!(conflict.contains("changed by someone else"), "{conflict}");
    assert_eq!(copy_row(&db, row_id).unwrap().data.get(&number.key), Some(&json!("12.5")));

    // A spent access token is made again once for calls made together, and the new pair is kept.
    let before = server.refresh_token_for_tests();
    server.spend_access_token();
    let mac_path = format!("/macs/{}", mac.mac_id);
    let (a, b, c) = tokio::join!(server.get("/macs"), server.get("/macs"), server.get(&mac_path));
    assert!(a.is_ok() && b.is_ok() && c.is_ok(), "{a:?} {b:?} {c:?}");
    assert_ne!(server.refresh_token_for_tests(), before, "the refresh token was replaced");
    assert!(server.get(&mac_path).await.is_ok(), "the session is still alive");

    // 8. Delete the row: gone here and on the server.
    delete_rows_in(&db, &server, sheet.sheet_id, vec![row_id]).await.unwrap();
    assert!(copy_row(&db, row_id).is_none());
    pull(&db, &server, Some(mac.mac_id)).await.unwrap();
    assert!(copy_row(&db, row_id).is_none());

    // 9. Sign out: the copy is empty, the address kept, the settings too.
    db.conn.lock().unwrap().execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('e2e', 'kept')", []).unwrap();
    assert!(count(&db, "SELECT COUNT(*) FROM macs") >= 1);
    let status = sign_out(&db, &server).await.unwrap();
    assert!(!status.signed_in && status.account.is_none());
    assert_eq!(status.url.as_deref(), Some(url.trim_end_matches('/')));
    for table in ["macs", "sheets", "sheet_rows", "imports"] {
        assert_eq!(count(&db, &format!("SELECT COUNT(*) FROM {table}")), 0, "{table} after sign-out");
    }
    assert_eq!(count(&db, "SELECT COUNT(*) FROM settings WHERE key = 'e2e'"), 1);
    assert!(add_rows_to(&db, &server, sheet.sheet_id, vec![Map::new()], None, None).await.unwrap_err().contains("Sign in"));
    println!("signed out; the copy is empty");

    // Tidy the scratch server: the MAC made here goes.
    sign_in(&db, &server, &url, &email, &password).await.unwrap();
    delete_mac_in(&db, &server, mac.mac_id).await.unwrap();
    let report = pull(&db, &server, None).await.unwrap();
    assert!(crate::db::copy::mac_ids(&db.conn.lock().unwrap()).unwrap().iter().all(|id| *id != mac.mac_id));
    println!("cleaned up: {report:?}");
    sign_out(&db, &server).await.unwrap();
    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

fn copy_sheet(db: &Db, sheet_id: i64) -> Sheet {
    crate::db::sheets::load_sheet(&db.conn.lock().unwrap(), sheet_id).unwrap()
}

fn copy_rows(db: &Db, sheet_id: i64) -> Vec<Row> {
    crate::db::rows::load_rows(&db.conn.lock().unwrap(), sheet_id).unwrap()
}

fn columns(value: Value) -> Vec<Column> {
    serde_json::from_value(value).unwrap()
}

/// Tables, columns, dashboards, imports and order: every other change, sent to the real server, checked in the copy
/// and again after a pull (so the copy matches what the server kept).
#[tokio::test]
#[ignore = "needs a scratch UKMAC server: set UKMAC_TEST_SERVER, UKMAC_TEST_ADMIN_EMAIL and UKMAC_TEST_ADMIN_PASSWORD"]
async fn server_e2e_tables_columns_imports_and_order() {
    let url = setting("UKMAC_TEST_SERVER");
    let email = setting("UKMAC_TEST_ADMIN_EMAIL");
    let password = setting("UKMAC_TEST_ADMIN_PASSWORD");
    let (db, server, dir) = scratch();
    sign_in(&db, &server, &url, &email, &password).await.unwrap();

    // A MAC without the template.
    let code = format!("E2E-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let input: MacInput = serde_json::from_value(json!({
        "macName": "Desk tables", "macCode": code, "crop": "chili", "useTemplate": false
    }))
    .unwrap();
    let mac = create_mac_in(&db, &server, input).await.unwrap();
    assert_eq!(mac.sheet_count, 0);
    let mac_id = mac.mac_id;

    // create_sheet with columns keyed as an Excel file keys them (n1, n2) and two rows: the server keys the columns
    // afresh (an ID first, then c2, c3) and the rows' cells follow them.
    let made = create_sheet_in(
        &db,
        &server,
        mac_id,
        "Zones".into(),
        None,
        Some("Plots of the farm".into()),
        Some("map".into()),
        Some(columns(json!([{"key": "n1", "name": "Plot", "type": "text"}, {"key": "n2", "name": "Area", "type": "number"}]))),
        Some(vec![
            Map::from_iter([("n1".to_string(), json!("A1")), ("n2".to_string(), json!("5"))]),
            Map::from_iter([("n1".to_string(), json!("A2")), ("n2".to_string(), json!("7"))]),
        ]),
    )
    .await
    .unwrap();
    let keys: Vec<(&str, &str)> = made.sheet.columns.iter().map(|c| (c.key.as_str(), c.name.as_str())).collect();
    println!("Zones columns: {keys:?}");
    assert!(made.sheet.columns[0].auto, "an ID column first");
    let plot = made.sheet.columns.iter().find(|c| c.name == "Plot").unwrap().key.clone();
    let area = made.sheet.columns.iter().find(|c| c.name == "Area").unwrap().key.clone();
    let id = made.sheet.columns[0].key.clone();
    assert!(plot.starts_with('c') && area.starts_with('c'));
    assert_eq!(made.rows.len(), 2);
    assert_eq!(made.rows[0].data.get(&plot), Some(&json!("A1")));
    assert_eq!(made.rows[1].data.get(&area), Some(&json!("7")));
    assert_eq!(made.rows[1].data.get(&id), Some(&json!("2")));
    assert!(made.rows.iter().all(|row| !row.data.contains_key("n1")));
    let zones = made.sheet.sheet_id;

    // A table that links to Zones' plots.
    let harvest = create_sheet_in(
        &db,
        &server,
        mac_id,
        "Harvest".into(),
        Some("Farm work".into()),
        None,
        Some("basket".into()),
        Some(columns(json!([
            {"key": "", "name": "Plot", "type": "link", "source": "'Zones'[Plot]"},
            {"key": "", "name": "Yield", "type": "number"},
            {"key": "", "name": "Double", "type": "formula", "formula": "=[Yield] * 2"}
        ]))),
        None,
    )
    .await
    .unwrap()
    .sheet
    .sheet_id;

    // update_sheet: renamed, its icon kept (none given), and the link in Harvest follows the new name.
    let renamed = update_sheet_in(&db, &server, zones, "Zone list".into(), None, None, None).await.unwrap();
    assert_eq!((renamed.title.as_str(), renamed.icon.as_deref(), renamed.about.as_str()), ("Zone list", Some("map"), "Plots of the farm"));
    let source = |db: &Db| copy_sheet(db, harvest).columns.iter().find(|c| c.name == "Plot").unwrap().source.clone();
    assert_eq!(source(&db).as_deref(), Some("'Zone list'[Plot]"));

    // save_columns: Plot renamed (Harvest's link follows) and a new column (the server keys it).
    let mut edited = copy_sheet(&db, zones).columns;
    edited.iter_mut().find(|c| c.key == plot).unwrap().name = "Plot code".into();
    let mut note = Column::new("Note", "text");
    note.key = "n9".into();
    edited.push(note);
    let saved = save_columns_in(&db, &server, zones, edited).await.unwrap();
    let new_key = saved.columns.iter().find(|c| c.name == "Note").unwrap().key.clone();
    println!("Note column keyed {new_key}");
    assert!(new_key.starts_with('c') && new_key != plot && new_key != area);
    assert_eq!(source(&db).as_deref(), Some("'Zone list'[Plot code]"));

    // save_dashboard, and back to the suggested one.
    let cards = json!({"cards": [{"kind": "count", "title": "Rows"}]});
    assert_eq!(save_dashboard_in(&db, &server, harvest, Some(cards.clone())).await.unwrap().dashboard, Some(cards.clone()));

    // add_rows as an import, listed, then undone.
    let import = ImportInfo { file_name: "zones.xlsx".into(), mode: "append".into() };
    let imported = add_rows_to(
        &db,
        &server,
        zones,
        vec![Map::from_iter([(plot.clone(), json!("B1"))]), Map::from_iter([(plot.clone(), json!("B2"))])],
        None,
        Some(import),
    )
    .await
    .unwrap();
    let import_id = imported[0].import_id.expect("the rows are the import's");
    let listed: Vec<(i64, i64)> = {
        let conn = db.conn.lock().unwrap();
        let mut statement = conn
            .prepare("SELECT import_id, (SELECT COUNT(*) FROM sheet_rows r WHERE r.import_id = i.import_id) FROM imports i WHERE sheet_id = ?1")
            .unwrap();
        statement.query_map([zones], |row| Ok((row.get(0)?, row.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(listed, [(import_id, 2)]);
    assert_eq!(undo_import_in(&db, &server, import_id).await.unwrap(), 2);
    assert_eq!(copy_rows(&db, zones).len(), 2);
    assert_eq!(count(&db, &format!("SELECT COUNT(*) FROM imports WHERE import_id = {import_id}")), 0);

    // reorder_sheets: Harvest first. reorder_rows: Zone list's two rows the other way round.
    reorder_sheets_in(&db, &server, mac_id, vec![harvest, zones]).await.unwrap();
    let order = |db: &Db| crate::db::sheets::load_sheets(&db.conn.lock().unwrap(), mac_id).unwrap().iter().map(|s| s.sheet_id).collect::<Vec<_>>();
    assert_eq!(order(&db), [harvest, zones]);
    let rows: Vec<i64> = copy_rows(&db, zones).iter().map(|r| r.row_id).collect();
    reorder_rows_in(&db, &server, zones, vec![rows[1], rows[0]]).await.unwrap();
    let row_order = |db: &Db| copy_rows(db, zones).iter().map(|r| r.row_id).collect::<Vec<_>>();
    assert_eq!(row_order(&db), [rows[1], rows[0]]);

    // update_mac.
    let input: MacInput = serde_json::from_value(json!({
        "macName": "Desk tables, renamed", "macCode": code, "macLocation": "Kampot", "crop": "chili", "startDate": "2026-11-01"
    }))
    .unwrap();
    let changed = update_mac_in(&db, &server, mac_id, input).await.unwrap();
    assert_eq!((changed.mac_name.as_str(), changed.mac_location.as_deref()), ("Desk tables, renamed", Some("Kampot")));
    assert_eq!(changed.start_date.as_deref(), Some("2026-11-01"));
    assert_eq!(changed.my_role.as_deref(), Some("admin"));

    // What the server kept is what the copy shows: pulled afresh, all of it is the same.
    let report = pull(&db, &server, Some(mac_id)).await.unwrap();
    println!("pull after the changes: {report:?}");
    assert!(report.problems.is_empty());
    assert_eq!(copy_sheet(&db, zones).title, "Zone list");
    assert_eq!(copy_sheet(&db, zones).icon.as_deref(), Some("map"));
    assert_eq!(source(&db).as_deref(), Some("'Zone list'[Plot code]"));
    assert_eq!(copy_sheet(&db, harvest).dashboard, Some(cards));
    assert_eq!(order(&db), [harvest, zones]);
    assert_eq!(row_order(&db), [rows[1], rows[0]]);
    assert_eq!(crate::db::macs::load_mac(&db.conn.lock().unwrap(), mac_id).unwrap().mac_name, "Desk tables, renamed");
    assert!(copy_sheet(&db, zones).columns.iter().any(|c| c.name == "Note" && c.key == new_key));

    // save_dashboard back to none; delete_sheet.
    assert_eq!(save_dashboard_in(&db, &server, harvest, None).await.unwrap().dashboard, None);
    delete_sheet_in(&db, &server, harvest).await.unwrap();
    assert_eq!(order(&db), [zones]);
    pull(&db, &server, Some(mac_id)).await.unwrap();
    assert_eq!(order(&db), [zones]);

    // Tidy the scratch server.
    delete_mac_in(&db, &server, mac_id).await.unwrap();
    pull(&db, &server, None).await.unwrap();
    assert!(crate::db::copy::mac_ids(&db.conn.lock().unwrap()).unwrap().iter().all(|id| *id != mac_id));
    sign_out(&db, &server).await.unwrap();
    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

/// A row the server takes for this table: every required typed column filled.
fn fillable_row(sheet: &Sheet) -> Map<String, Value> {
    let mut cells = Map::new();
    for column in sheet.columns.iter().filter(|c| !c.auto && c.col_type != "formula") {
        if column.required || cells.is_empty() {
            if let Some(value) = valid_value(column) {
                cells.insert(column.key.clone(), Value::String(value));
            }
        }
    }
    cells
}

#[tokio::test]
#[ignore = "needs a scratch UKMAC server: set UKMAC_TEST_SERVER, UKMAC_TEST_ADMIN_EMAIL and UKMAC_TEST_ADMIN_PASSWORD"]
async fn server_e2e_roles_farm_staff_manager_visitor() {
    let url = setting("UKMAC_TEST_SERVER");
    let admin_email = setting("UKMAC_TEST_ADMIN_EMAIL");
    let admin_password = setting("UKMAC_TEST_ADMIN_PASSWORD");

    // The admin makes a farm from the template, and three people on it.
    let (admin_db, admin, admin_dir) = scratch();
    sign_in(&admin_db, &admin, &url, &admin_email, &admin_password).await.unwrap();
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let input: MacInput = serde_json::from_value(json!({
        "macName": format!("Desk roles {tag}"), "macCode": format!("ROLE-{tag}"), "crop": "chili", "useTemplate": true
    }))
    .unwrap();
    let mac = create_mac_in(&admin_db, &admin, input).await.unwrap();
    let workbook = crate::db::macs::workbook(&admin_db.conn.lock().unwrap(), mac.mac_id).unwrap();
    let tables: Vec<Sheet> = workbook.sheets.iter().map(|entry| entry.sheet.clone()).collect();
    assert!(tables.len() >= 2, "the template gives several tables");
    let (assigned, other) = (tables[0].clone(), tables[1].clone());

    // A throwaway password for the three, never printed.
    let password = format!("Desk-{}-roles-9!", uuid::Uuid::new_v4().simple());
    let mut people = Vec::new();
    for role in ["farm_staff", "manager", "visitor"] {
        let email = format!("desk-{}-{tag}@example.test", role.replace('_', "-"));
        admin
            .post("/users", &json!({ "email": email, "fullName": format!("Desk {role}"), "password": password, "role": "user" }))
            .await
            .unwrap();
        admin.put(&format!("/macs/{}/access", mac.mac_id), &json!({ "email": email, "role": role })).await.unwrap();
        people.push(email);
    }
    let (staff_email, manager_email, visitor_email) = (people[0].clone(), people[1].clone(), people[2].clone());
    admin
        .put(
            &format!("/macs/{}/tasks/{}/assignees", mac.mac_id, assigned.sheet_id),
            &json!({ "emails": [staff_email] }),
        )
        .await
        .unwrap();
    // A row by the admin in the table given to the staff member: not theirs, so they don't see it.
    let admins_row = add_rows_to(&admin_db, &admin, assigned.sheet_id, vec![fillable_row(&assigned)], None, None).await.unwrap();
    println!("farm {} with tables {:?} (given to staff) and {:?}", mac.mac_code, assigned.title, other.title);

    // Farm staff: only the table given to them, only their own rows; they add, change and delete their row.
    let (staff_db, staff, staff_dir) = scratch();
    sign_in(&staff_db, &staff, &url, &staff_email, &password).await.unwrap();
    let theirs = crate::db::macs::workbook(&staff_db.conn.lock().unwrap(), mac.mac_id).unwrap();
    assert_eq!(theirs.mac.my_role.as_deref(), Some("farm_staff"));
    assert_eq!(theirs.sheets.iter().map(|entry| entry.sheet.sheet_id).collect::<Vec<_>>(), vec![assigned.sheet_id]);
    assert!(theirs.sheets[0].rows.is_empty(), "the admin's row is not theirs");
    let added = add_rows_to(&staff_db, &staff, assigned.sheet_id, vec![fillable_row(&assigned)], None, None).await.unwrap();
    let row = added[0].clone();
    assert_eq!(row.created_by.as_deref(), Some(staff_email.as_str()));
    let typed = assigned.columns.iter().find(|c| !c.auto && c.col_type == "text").expect("a text column").clone();
    let key = typed.key.clone();
    let change = CellChange { row_id: row.row_id, key: key.clone(), value: Some("changed by staff".into()), version: Some(row.version) };
    let edited = update_cells_in(&staff_db, &staff, assigned.sheet_id, vec![change]).await.unwrap();
    assert_eq!(edited[0].version, row.version + 1);
    let elsewhere = add_rows_to(&staff_db, &staff, other.sheet_id, vec![fillable_row(&other)], None, None).await.unwrap_err();
    println!("staff, table not given to them: {elsewhere}");
    let not_theirs = vec![CellChange { row_id: admins_row[0].row_id, key: key.clone(), value: Some("x".into()), version: Some(1) }];
    // A row they can't see isn't in their copy, so an edit to it is never sent.
    assert!(update_cells_in(&staff_db, &staff, assigned.sheet_id, not_theirs).await.unwrap().is_empty());
    let untouched = admin.get(&format!("/macs/{}/sheets/{}/rows/{}", mac.mac_id, assigned.sheet_id, admins_row[0].row_id)).await.unwrap();
    assert_eq!(untouched["version"], json!(1), "the admin's row is unchanged");
    // Asked of the server straight, it is not found for them.
    let hidden = staff.get(&format!("/macs/{}/sheets/{}/rows/{}", mac.mac_id, assigned.sheet_id, admins_row[0].row_id)).await.unwrap_err();
    println!("staff asking the server for the admin's row: {}", hidden.plain());
    assert_eq!(hidden.status(), Some(404));
    delete_rows_in(&staff_db, &staff, assigned.sheet_id, vec![row.row_id]).await.unwrap();
    assert!(copy_row(&staff_db, row.row_id).is_none());
    println!("staff: one table, own rows only, added, changed and deleted their row");

    // Manager: every table and row of the farm, and changes nothing.
    let (manager_db, manager, manager_dir) = scratch();
    sign_in(&manager_db, &manager, &url, &manager_email, &password).await.unwrap();
    let seen = crate::db::macs::workbook(&manager_db.conn.lock().unwrap(), mac.mac_id).unwrap();
    assert_eq!(seen.mac.my_role.as_deref(), Some("manager"));
    assert_eq!(seen.sheets.len(), tables.len());
    let rows: usize = seen.sheets.iter().map(|entry| entry.rows.len()).sum();
    assert_eq!(rows, 1, "the admin's row (the staff member's was deleted)");
    let refused = add_rows_to(&manager_db, &manager, assigned.sheet_id, vec![fillable_row(&assigned)], None, None).await.unwrap_err();
    println!("manager adding a row: {refused}");
    assert_eq!(count(&manager_db, "SELECT COUNT(*) FROM sheet_rows"), 1, "nothing written to the copy");

    // Visitor: the farm, without its tables.
    let (visitor_db, visitor, visitor_dir) = scratch();
    let status = sign_in(&visitor_db, &visitor, &url, &visitor_email, &password).await.unwrap();
    println!("visitor: last error {:?}", status.last_error);
    let farm = crate::db::macs::workbook(&visitor_db.conn.lock().unwrap(), mac.mac_id).unwrap();
    assert_eq!(farm.mac.my_role.as_deref(), Some("visitor"));
    assert!(farm.sheets.is_empty());
    assert_eq!(count(&visitor_db, "SELECT COUNT(*) FROM sheet_rows"), 0);
    println!("visitor: the farm without tables");

    // Tidy: everyone signs out, the farm goes and the three accounts are turned off.
    for (db, server) in [(&staff_db, &staff), (&manager_db, &manager), (&visitor_db, &visitor)] {
        sign_out(db, server).await.unwrap();
    }
    let users = admin.get("/users").await.unwrap();
    for user in users.as_array().into_iter().flatten() {
        if people.iter().any(|email| Some(email.as_str()) == user["email"].as_str()) {
            admin.patch(&format!("/users/{}", user["userId"]), &json!({ "isActive": false })).await.unwrap();
        }
    }
    delete_mac_in(&admin_db, &admin, mac.mac_id).await.unwrap();
    sign_out(&admin_db, &admin).await.unwrap();
    for dir in [admin_dir, staff_dir, manager_dir, visitor_dir] {
        let _ = std::fs::remove_dir_all(dir);
    }
}
