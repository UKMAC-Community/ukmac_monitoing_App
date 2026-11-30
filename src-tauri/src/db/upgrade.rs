//! Tables made by an earlier version, brought up to what the template gives them now: once, the first time the app opens
//! after an update, on every computer, so nobody has to press anything (and nothing of theirs is lost).
//!
//! For each table a step names (by the template it was made from), each column of the template:
//!
//! - one the table has (same stage box, group and name) takes the template's other names, so a Google tab's header it
//!   answers to now fills it;
//! - one the table hasn't, but has a column of its own for under the sheet's name (`zone_plot`, `Plants Eligible for
//!   Pruning`: what Sync or an import added when the template had no column for that header), *is* that column: it is
//!   renamed and typed as the template's, keeping its key, so its values and the Google link's match stay with it;
//!   one the template's column already is, but empty, takes that column's values and the column goes;
//! - one the table has nothing for is added, empty, after the template's column before it.
//!
//! A Google link's remembered headers follow: a header that went to a column which no longer answers to it (Fertilizer's
//! `applied` went to Date; it is Applied's now) goes to the one that does, with what it had filled; a header left out when
//! the table had no column for it goes to the column just added for it. A header the person left out while a column for it
//! was there stays left out. A linked table that changed is read again from Google at the next check (`RESYNC_KEY`), so
//! its cells are written as the new columns want them.
//!
//! A step can also take out a column of a table's own (not its template's) that an older tab's header gave it, when nothing
//! is in it; the link leaves that header out from then on, so a tab that still has it doesn't bring it back.
//!
//! The steps taken are kept in `settings` (`STEP_KEY`): each runs once, so a column the person deletes afterwards stays deleted.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::{Map, Value};

use crate::models::Column;
use crate::services::template;

/// How many of `STEPS` this database has taken.
pub const STEP_KEY: &str = "template.step";
/// The linked tables (a JSON list of sheet ids) to read again from Google, as soon as the app can.
pub const RESYNC_KEY: &str = "google.resync";

/// A release's change to the template tables. Add a step (never edit one already shipped) when a release changes a template
/// table's columns.
struct Step {
    /// The template tables whose columns it changed: each is brought up to its template.
    tables: &'static [&'static str],
    /// Columns a table has of its own (not its template's) that it takes out when nothing is in them: (template, column name).
    drop: &'static [(&'static str, &'static str)],
    /// Of `tables`, those whose template columns are put in the template's order when one of the table's own columns became
    /// the template's (a column of the person's own stays where it is): a tab's headers Sync had added at the end, in the
    /// tab's order, then read as the table made new does.
    ordered: &'static [&'static str],
    /// Headers of a tab that a table's Google link leaves out from then on: (template, header). A tab's header that is a
    /// column's own name but means something else there (the Fertilizer and Pesticide tabs' `zone`, ZONE1, beside their `block`,
    /// the plot the Zone column holds) would otherwise fill that column, ahead of the header that should. A link that has the
    /// header fill some other column keeps it.
    left_out: &'static [(&'static str, &'static str)],
}

const STEPS: &[Step] = &[
    // 1 (the update after 0.1.13): Fertigation, Pruning and Pesticides read the farm sheet's Fertilizer, Pruning and Fungicide
    // tabs column by column (0.1.13 gave them Date, Zone and Note only); Fertilizer's `applied` (TRUE/FALSE) is Fertigation's
    // Applied, not its Date; Pruning's Plants answers to "Plants Eligible for Pruning", as the tab names it now.
    Step { tables: &["fertigation", "pruning", "pesticides"], drop: &[], ordered: &[], left_out: &[] },
    // 2: Plant Progress has the farm sheet's two-line header: Plant count under "Total chili plants planted", the replant date and
    // count under "Replanting plants", Dead plant under "Plant dead after planting". The columns keep their keys and values
    // (a column of the table that the template now has in a group is that column).
    Step { tables: &["zone-records"], drop: &[], ordered: &[], left_out: &[] },
    // 3: Harvest's "Main file link:", a note's label an older Harvest tab had among its headers (Sync made it a column; the
    // tab has Zone Plot, Chili Type, Date Harvest and Harvest Yield now), goes.
    Step { tables: &[], drop: &[("harvest", "Main file link:")], ordered: &[], left_out: &[] },
    // 4: Plant Progress answers to the farm sheet's own headers (Seedling batch, Chili variety, Block #, Planting date, Date #, the
    // header of each group, Others), so a tab is matched without anyone pointing at it; the Replant date and count a Connect had
    // crossed (the sheet's "Replanting plants › Date" went to the count) are put the right way round.
    Step { tables: &["zone-records"], drop: &[], ordered: &[], left_out: &[] },
    // 5: Fertigation reads the farm sheet's Fertilizer tab as it is now, a row for each fertilizer of a plot's round (item_id,
    // record_id, block, application_no, component, planned_qty, planned_unit, applied_qty, applied_unit, planned_qty_std,
    // applied_qty_std, std_unit, item_status): the block is its Zone, the component its Fertilizer, what was applied its Quantity,
    // and the rest get columns of their own. The columns a Sync had made for those headers become (or fold into) them, in the
    // template's order (what was applied beside its unit, not ahead of what was planned).
    Step { tables: &["fertigation"], drop: &[], ordered: &["fertigation"], left_out: &[] },
    // 6: Pesticides reads the farm sheet's Pesticide tab (spray_id, block, zone, caretaker, program, round_no, applied_date, target,
    // active_ingredient, ingredient_type, dosage_qty, dosage_unit, dosage_std, std_unit, situation, situation_group_id, status): the
    // block is its Zone, round_no its Application, target its Disease, applied_date its Date, dosage_qty its Dose, and the rest get
    // columns of their own, in the template's order. The Fungicide tab's names are still read.
    Step { tables: &["pesticides"], drop: &[], ordered: &["pesticides"], left_out: &[] },
    // 7: Fertigation also has the farm sheet's Planned date (beside the Date it was applied) and its Noted, for a tab that has them.
    // Added in the template's order; a table that has neither keeps its columns as they are.
    Step { tables: &["fertigation"], drop: &[], ordered: &[], left_out: &[] },
    // 8: The farm sheet as it is on 2026-11-27. Its Fertilizer tab has a row for each item of a plot's round: item_id, season_code,
    // site_code, zone, block, batch, caretaker, planting_date, application_no, planned_date, actual_date, days_late and
    // application_status (Status). Its Pesticide tab has the day planned and how late beside the day done: spray_id, block, zone,
    // caretaker, round_no, planned_date, actual_date, days_late, target, active_ingredient, ingredient_type, dosage_qty,
    // dosage_unit, dosage_std, std_unit, situation, status. Both say a plot's `zone` (ZONE1) before or after its `block`: the
    // links leave `zone` out, so the plot column is filled by `block` whatever the order.
    Step {
        tables: &["fertigation", "pesticides"],
        drop: &[],
        ordered: &[],
        left_out: &[("fertigation", "zone"), ("pesticides", "zone")],
    },
    // 9: Zone Measurement's Zone and Zone number are picked from the Zones table (links to its Zone and Zone number), no longer
    // worked out from the plot by formula, and answer to the farm sheet's "Zone name" and "Zone #": the tab's headers its link left
    // out while those were formulas fill them now.
    Step { tables: &["zone-measurement"], drop: &[], ordered: &[], left_out: &[] },
];

pub fn run(conn: &mut Connection) -> rusqlite::Result<()> {
    let taken: usize = conn
        .query_row("SELECT value FROM settings WHERE key = ?1", [STEP_KEY], |row| row.get::<_, String>(0))
        .optional()?
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0);
    if taken >= STEPS.len() {
        return Ok(());
    }
    let keys: HashSet<&str> = STEPS[taken..].iter().flat_map(|step| step.tables.iter().copied()).collect();
    let drops: Vec<(&str, &str)> = STEPS[taken..].iter().flat_map(|step| step.drop.iter().copied()).collect();
    let ordered: HashSet<&str> = STEPS[taken..].iter().flat_map(|step| step.ordered.iter().copied()).collect();
    let left_out: Vec<(&str, &str)> = STEPS[taken..].iter().flat_map(|step| step.left_out.iter().copied()).collect();
    let tx = conn.transaction()?;
    let sheets: Vec<(i64, String)> = {
        let mut statement = tx.prepare("SELECT sheet_id, template_key FROM sheets WHERE template_key IS NOT NULL ORDER BY sheet_id")?;
        let found = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        found
    };
    let mut resync = Vec::new();
    for (sheet_id, key) in sheets {
        if keys.contains(key.as_str()) && upgrade_table(&tx, sheet_id, &key, ordered.contains(key.as_str()))? {
            resync.push(sheet_id);
        }
        let names: Vec<&str> = drops.iter().filter(|(table, _)| *table == key).map(|(_, name)| *name).collect();
        if !names.is_empty() {
            drop_columns(&tx, sheet_id, &key, &names)?;
        }
        let headers: Vec<&str> = left_out.iter().filter(|(table, _)| *table == key).map(|(_, header)| *header).collect();
        if !headers.is_empty() && leave_out_headers(&tx, sheet_id, &headers)? && !resync.contains(&sheet_id) {
            resync.push(sheet_id);
        }
    }
    if !resync.is_empty() {
        let mut ids: Vec<i64> = tx
            .query_row("SELECT value FROM settings WHERE key = ?1", [RESYNC_KEY], |row| row.get::<_, String>(0))
            .optional()?
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        for id in resync {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        set(&tx, RESYNC_KEY, &serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into()))?;
    }
    set(&tx, STEP_KEY, &STEPS.len().to_string())?;
    tx.commit()
}

fn set(tx: &Transaction, key: &str, value: &str) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// A name as a Google tab's header is matched (the app's `normalizeHeader`): spacing and case aside, a trailing `*` dropped.
pub(crate) fn normalize(value: &str) -> String {
    let mut text = value.trim_start_matches('\u{feff}').to_string();
    for mark in ['›', '·'] {
        text = text.split(mark).map(str::trim).collect::<Vec<_>>().join(&format!(" {mark} "));
    }
    let text = text.trim();
    let text = text.trim_end_matches('*').trim_end();
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// A column told apart by its stage box, group and name, spacing and case aside (the app's `columnIdentity`).
fn same_column(a: &Column, b: &Column) -> bool {
    let clean = |text: Option<&str>| text.unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    clean(a.box_name.as_deref()) == clean(b.box_name.as_deref())
        && clean(a.group.as_deref()) == clean(b.group.as_deref())
        && clean(Some(&a.name)) == clean(Some(&b.name))
}

/// Every name a column answers to, as headers are matched.
fn names_of(column: &Column) -> HashSet<String> {
    std::iter::once(&column.name).chain(column.aliases.iter()).map(|name| normalize(name)).collect()
}

fn has_value(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::String(text)) => !text.trim().is_empty(),
        Some(_) => true,
    }
}

/// A cell moved to a yes/no column, written as one ("Yes", "TRUE" → "true"); anything else is moved as it is.
fn as_cell_of(column: &Column, value: Value) -> Value {
    if column.col_type != "yesno" {
        return value;
    }
    let text = match &value {
        Value::String(text) => text.trim().to_lowercase(),
        Value::Bool(yes) => yes.to_string(),
        other => other.to_string(),
    };
    match text.as_str() {
        "yes" | "y" | "true" | "1" | "ok" | "✓" => Value::String("true".into()),
        "no" | "n" | "false" | "0" => Value::String("false".into()),
        _ => value,
    }
}

/// Moves each row's value from one column to another that has none (the first column's cell goes either way).
fn move_values(rows: &mut [(i64, Map<String, Value>, bool)], from: &str, to: &Column) {
    for (_, data, changed) in rows.iter_mut() {
        let Some(value) = data.remove(from) else { continue };
        *changed = true;
        if has_value(Some(&value)) && !has_value(data.get(&to.key)) {
            data.insert(to.key.clone(), as_cell_of(to, value));
        }
    }
}

/// Every text in `value` that is exactly the key `from` (a column a card or chart reads) becomes `to`. True when one was.
fn rename_key(value: &mut Value, from: &str, to: &str) -> bool {
    match value {
        Value::String(text) if text == from => {
            *text = to.to_string();
            true
        }
        Value::Array(items) => items.iter_mut().fold(false, |found, item| rename_key(item, from, to) || found),
        Value::Object(map) => map.values_mut().fold(false, |found, item| rename_key(item, from, to) || found),
        _ => false,
    }
}

/// Takes out the table's own columns of these names (never its template's, nor its ID) when no row has anything in them. A
/// Google tab's header that filled one, or goes by its name, is left out from then on (nothing to read again: they were empty).
fn drop_columns(tx: &Transaction, sheet_id: i64, template_key: &str, names: &[&str]) -> rusqlite::Result<()> {
    let template = template::chili_template().into_iter().find(|sheet| sheet.key == template_key).map(|sheet| sheet.columns).unwrap_or_default();
    let text: String = tx.query_row("SELECT columns FROM sheets WHERE sheet_id = ?1", [sheet_id], |row| row.get(0))?;
    let Ok(mut columns) = serde_json::from_str::<Vec<Column>>(&text) else {
        return Ok(());
    };
    let mut rows: Vec<(i64, Map<String, Value>)> = {
        let mut statement = tx.prepare("SELECT row_id, data FROM sheet_rows WHERE sheet_id = ?1")?;
        let found = statement
            .query_map([sheet_id], |row| {
                let data: String = row.get(1)?;
                Ok((row.get(0)?, serde_json::from_str(&data).unwrap_or_default()))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        found
    };
    let wanted: HashSet<String> = names.iter().map(|name| normalize(name)).collect();
    let gone: Vec<Column> = columns
        .iter()
        .filter(|column| !column.auto && wanted.contains(&normalize(&column.name)))
        .filter(|column| !template.iter().any(|item| same_column(column, item)))
        .filter(|column| !rows.iter().any(|(_, data)| has_value(data.get(&column.key))))
        .cloned()
        .collect();
    if gone.is_empty() {
        return Ok(());
    }
    columns.retain(|column| !gone.iter().any(|item| item.key == column.key));
    tx.execute(
        "UPDATE sheets SET columns = ?2, updated_at = datetime('now') WHERE sheet_id = ?1",
        params![sheet_id, serde_json::to_string(&columns).unwrap_or(text)],
    )?;
    // Their empty cells, so nothing is left under a key a later column could be given.
    for (row_id, data) in rows.iter_mut() {
        let before = data.len();
        for column in &gone {
            data.remove(&column.key);
        }
        if data.len() != before {
            tx.execute(
                "UPDATE sheet_rows SET data = ?2 WHERE row_id = ?1",
                params![*row_id, serde_json::to_string(data).unwrap_or_else(|_| "{}".into())],
            )?;
        }
    }
    let map: Option<String> = tx
        .query_row("SELECT header_map FROM google_links WHERE sheet_id = ?1 AND origin IS NOT 'app'", [sheet_id], |row| row.get(0))
        .optional()?;
    if let Some(map) = map {
        let mut header_map: Map<String, Value> = serde_json::from_str(&map).unwrap_or_default();
        for value in header_map.values_mut() {
            if gone.iter().any(|column| value.as_str() == Some(column.key.as_str())) {
                *value = Value::String(String::new());
            }
        }
        for column in &gone {
            header_map.insert(normalize(&column.name), Value::String(String::new()));
        }
        tx.execute(
            "UPDATE google_links SET header_map = ?2 WHERE sheet_id = ?1",
            params![sheet_id, serde_json::to_string(&header_map).unwrap_or_else(|_| "{}".into())],
        )?;
    }
    Ok(())
}

/// A table's Google link leaves these headers out from then on (written as `""` in its header map), unless it has one fill a
/// column other than the table's plot (its link to Zones). True when a header that had filled the plot column was taken from
/// it: the table's rows have that header's values in the plot, so it should be read again.
fn leave_out_headers(tx: &Transaction, sheet_id: i64, headers: &[&str]) -> rusqlite::Result<bool> {
    let Some(text) = tx
        .query_row("SELECT header_map FROM google_links WHERE sheet_id = ?1", [sheet_id], |row| row.get::<_, String>(0))
        .optional()?
    else {
        return Ok(false);
    };
    let mut map: Map<String, Value> = serde_json::from_str(&text).unwrap_or_default();
    let columns: Vec<Column> = tx
        .query_row("SELECT columns FROM sheets WHERE sheet_id = ?1", [sheet_id], |row| row.get::<_, String>(0))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    let plot: Option<String> = columns
        .iter()
        .find(|column| column.col_type == "link" && column.source.as_deref().is_some_and(|source| normalize(source) == normalize(template::ZONE_SOURCE)))
        .map(|column| column.key.clone());
    let mut changed = false;
    let mut took_the_plot = false;
    for header in headers {
        let found: Vec<String> = map.keys().filter(|name| normalize(name) == normalize(header)).cloned().collect();
        match found.first() {
            None => {
                map.insert(header.to_string(), Value::String(String::new()));
                changed = true;
            }
            Some(name) => {
                let key = map[name].as_str().unwrap_or("").to_string();
                if key.is_empty() {
                    continue;
                }
                if plot.as_deref() == Some(key.as_str()) {
                    map.insert(name.clone(), Value::String(String::new()));
                    changed = true;
                    took_the_plot = true;
                }
            }
        }
    }
    if changed {
        tx.execute(
            "UPDATE google_links SET header_map = ?1 WHERE sheet_id = ?2",
            params![Value::Object(map).to_string(), sheet_id],
        )?;
    }
    Ok(took_the_plot)
}

/// Brings one table up to its template (`in_order`: see `Step::ordered`). True when it is read from Google and changed (so
/// it should be read again).
fn upgrade_table(tx: &Transaction, sheet_id: i64, template_key: &str, in_order: bool) -> rusqlite::Result<bool> {
    let Some(template) = template::chili_template().into_iter().find(|sheet| sheet.key == template_key).map(|sheet| sheet.columns) else {
        return Ok(false);
    };
    let (text, next_key, dashboard): (String, i64, Option<String>) = tx.query_row(
        "SELECT columns, next_key, dashboard FROM sheets WHERE sheet_id = ?1",
        [sheet_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    // The table's own dashboard names columns by key: one folded into another is named by the other's after.
    let mut dashboard: Option<Value> = dashboard.and_then(|text| serde_json::from_str(&text).ok());
    let mut dashboard_changed = false;
    // A table whose columns can't be read is left as it is.
    let Ok(mut columns) = serde_json::from_str::<Vec<Column>>(&text) else {
        return Ok(false);
    };
    let link: Option<(String, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT header_map, last_synced_at, origin FROM google_links WHERE sheet_id = ?1",
            [sheet_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    // A link the app writes to (a sheet made from the table) is never read: its headers are the table's own.
    let read_from_google = link.as_ref().is_some_and(|(_, _, origin)| origin.as_deref() != Some("app"));
    let mut header_map: Map<String, Value> = link
        .as_ref()
        .filter(|_| read_from_google)
        .and_then(|(map, _, _)| serde_json::from_str(map).ok())
        .unwrap_or_default();
    let mut rows: Vec<(i64, Map<String, Value>, bool)> = {
        let mut statement = tx.prepare("SELECT row_id, data FROM sheet_rows WHERE sheet_id = ?1")?;
        let found = statement
            .query_map([sheet_id], |row| {
                let data: String = row.get(1)?;
                Ok((row.get(0)?, serde_json::from_str(&data).unwrap_or_default(), false))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        found
    };

    let mut next = next_key.max(
        columns.iter().filter_map(|column| column.key.strip_prefix('c')?.parse::<i64>().ok()).max().unwrap_or(0) + 1,
    );
    let mut changed = false;
    let mut map_changed = false;
    // The template's columns this update gave the table (added, or one of its own made the template's).
    let mut given: HashSet<String> = HashSet::new();
    // Of those, the ones that were formulas until now: no header could fill them, so the tab's headers for them were left out.
    let mut were_formulas: HashSet<String> = HashSet::new();
    // One of the table's own columns was made the template's: it stands where Sync had put it, not where the template has it.
    let mut made_from_own = false;
    let is_template = |column: &Column| template.iter().any(|item| same_column(column, item));
    let filled = |rows: &[(i64, Map<String, Value>, bool)], key: &str| rows.iter().any(|(_, data, _)| has_value(data.get(key)));
    let mut last: Option<String> = columns.iter().find(|column| column.auto).map(|column| column.key.clone());

    for item in template.iter().filter(|column| !column.auto) {
        let wanted = names_of(item);
        // The table's own columns (not the template's) for a header this one answers to: by their name, or by the header the link filled them from.
        let strays: Vec<String> = columns
            .iter()
            .filter(|column| !column.auto && column.col_type != "formula" && !is_template(column))
            .filter(|column| {
                wanted.contains(&normalize(&column.name))
                    || header_map.iter().any(|(header, key)| key.as_str() == Some(column.key.as_str()) && wanted.contains(&normalize(header)))
            })
            .map(|column| column.key.clone())
            .collect();
        let key = match columns.iter().position(|column| same_column(column, item)) {
            Some(at) => {
                if columns[at].aliases != item.aliases {
                    columns[at].aliases = item.aliases.clone();
                    changed = true;
                }
                // Its type, as the template has it (Sync made Applicable text, its TRUE / FALSE now a yes / no).
                if columns[at].col_type != item.col_type {
                    if columns[at].col_type == "formula" {
                        given.insert(columns[at].key.clone());
                        were_formulas.insert(columns[at].key.clone());
                    }
                    columns[at].col_type = item.col_type.clone();
                    columns[at].source = item.source.clone();
                    columns[at].options = item.options.clone();
                    columns[at].formula = item.formula.clone();
                    let key = columns[at].key.clone();
                    for (_, data, changed_row) in rows.iter_mut() {
                        if let Some(value) = data.get(&key).cloned() {
                            let written = as_cell_of(item, value.clone());
                            if written != value {
                                data.insert(key.clone(), written);
                                *changed_row = true;
                            }
                        }
                    }
                    changed = true;
                }
                let target = columns[at].clone();
                for stray in &strays {
                    // Only into a column that holds nothing: two sets of values are left for the person to look at.
                    if filled(&rows, &target.key) {
                        break;
                    }
                    move_values(&mut rows, stray, &target);
                    columns.retain(|column| column.key != *stray);
                    if let Some(dashboard) = dashboard.as_mut() {
                        dashboard_changed |= rename_key(dashboard, stray, &target.key);
                    }
                    for value in header_map.values_mut() {
                        if value.as_str() == Some(stray.as_str()) {
                            *value = Value::String(target.key.clone());
                        }
                    }
                    changed = true;
                    map_changed = true;
                }
                target.key
            }
            None => {
                if let Some(stray) = strays.first() {
                    // That column is this one: the template's name, type and other names; its key, values and width kept.
                    let column = columns.iter_mut().find(|column| column.key == *stray).unwrap();
                    *column = Column { key: stray.clone(), width: column.width, ..item.clone() };
                    for (_, data, changed_row) in rows.iter_mut() {
                        if let Some(value) = data.get(stray).cloned() {
                            let written = as_cell_of(item, value.clone());
                            if written != value {
                                data.insert(stray.clone(), written);
                                *changed_row = true;
                            }
                        }
                    }
                    changed = true;
                    made_from_own = true;
                    given.insert(stray.clone());
                    stray.clone()
                } else {
                    let key = format!("c{next}");
                    next += 1;
                    let at = last
                        .as_ref()
                        .and_then(|last| columns.iter().position(|column| column.key == *last))
                        .map_or(0, |at| at + 1);
                    columns.insert(at, Column { key: key.clone(), ..item.clone() });
                    changed = true;
                    given.insert(key.clone());
                    key
                }
            }
        };
        // New columns go after the furthest of the template's the table has so far (a 0.1.13 table has its Date first).
        let at = |key: &str| columns.iter().position(|column| column.key == key);
        if last.as_deref().and_then(at).is_none_or(|furthest| at(&key).is_some_and(|here| here > furthest)) {
            last = Some(key);
        }
    }

    // The template's columns in the template's order, in the places they have between them (a column of the person's own stays
    // where it is).
    if in_order && made_from_own {
        let order = |column: &Column| template.iter().position(|item| same_column(column, item));
        let places: Vec<usize> = columns.iter().enumerate().filter(|(_, column)| !column.auto && order(column).is_some()).map(|(at, _)| at).collect();
        let mut sorted: Vec<Column> = places.iter().map(|at| columns[*at].clone()).collect();
        sorted.sort_by_key(|column| order(column));
        for (at, column) in places.into_iter().zip(sorted) {
            columns[at] = column;
        }
    }

    // The link's remembered headers, to the columns that answer to them now.
    if read_from_google {
        let answering = |header: &str| -> Option<Column> {
            let name = normalize(header);
            let found: Vec<&Column> = columns.iter().filter(|column| is_template(column) && names_of(column).contains(&name)).collect();
            (found.len() == 1).then(|| found[0].clone())
        };
        // Two headers that went to each other's columns (a Replant date and count crossed when they were paired) swap back: neither
        // can move alone, as the other still fills its column.
        let keyed = |map: &Map<String, Value>, header: &str| map.get(header).and_then(Value::as_str).unwrap_or("").to_string();
        let all: Vec<String> = header_map.keys().cloned().collect();
        for a in &all {
            let (Some(want_a), have_a) = (answering(a), keyed(&header_map, a)) else { continue };
            if have_a.is_empty() || have_a == want_a.key {
                continue;
            }
            for b in all.iter().filter(|b| *b != a) {
                let Some(want_b) = answering(b) else { continue };
                if keyed(&header_map, b) == want_a.key && have_a == want_b.key {
                    header_map.insert(a.clone(), Value::String(want_a.key.clone()));
                    header_map.insert(b.clone(), Value::String(want_b.key.clone()));
                    map_changed = true;
                    break;
                }
            }
        }
        // A header under the tab's group names ("Planting plan … › Zone #") answers by its own name, the last part, as the app's
        // matcher reads it: only for a column that was a formula until now, and only when no other header of the tab has that name.
        let own_name = |header: &str| normalize(header).rsplit(" › ").next().unwrap_or("").to_string();
        let by_own_name: HashMap<String, Column> = header_map
            .iter()
            .filter(|(_, key)| key.as_str().unwrap_or("").is_empty())
            .filter_map(|(header, _)| {
                let name = own_name(header);
                if header_map.keys().filter(|other| own_name(other) == name).count() != 1 {
                    return None;
                }
                let found: Vec<&Column> =
                    columns.iter().filter(|column| were_formulas.contains(&column.key) && names_of(column).contains(&name)).collect();
                (found.len() == 1).then(|| (header.clone(), found[0].clone()))
            })
            .collect();
        let headers: Vec<String> = header_map.keys().cloned().collect();
        for header in headers {
            let current = header_map.get(&header).and_then(Value::as_str).unwrap_or("").to_string();
            let Some(target) = answering(&header).or_else(|| if current.is_empty() { by_own_name.get(&header).cloned() } else { None }) else {
                continue;
            };
            if current == target.key {
                continue;
            }
            // Another header fills that column already: it stays so.
            if header_map.iter().any(|(other, key)| *other != header && key.as_str() == Some(target.key.as_str())) {
                continue;
            }
            let moves = if current.is_empty() {
                // Left out: on purpose while a column for it was there; for want of one if this update just gave it.
                given.contains(&target.key)
            } else {
                match columns.iter().find(|column| column.key == current) {
                    None => true,
                    // It went to a column of the template's that doesn't answer to it (any more).
                    Some(column) => is_template(column) && !names_of(column).contains(&normalize(&header)),
                }
            };
            if !moves {
                continue;
            }
            // What it filled goes with it, when that column was filled from this header alone and the new one is empty.
            let only_this = !header_map.iter().any(|(other, key)| *other != header && key.as_str() == Some(current.as_str()));
            if !current.is_empty() && only_this && !filled(&rows, &target.key) && columns.iter().any(|column| column.key == current) {
                move_values(&mut rows, &current, &target);
            }
            header_map.insert(header, Value::String(target.key.clone()));
            map_changed = true;
        }
    }

    if !changed && !map_changed && !rows.iter().any(|(_, _, changed)| *changed) {
        return Ok(false);
    }
    tx.execute(
        "UPDATE sheets SET columns = ?2, next_key = ?3, updated_at = datetime('now') WHERE sheet_id = ?1",
        params![sheet_id, serde_json::to_string(&columns).unwrap_or(text), next],
    )?;
    for (row_id, data, changed_row) in &rows {
        if *changed_row {
            tx.execute(
                "UPDATE sheet_rows SET data = ?2 WHERE row_id = ?1",
                params![row_id, serde_json::to_string(data).unwrap_or_else(|_| "{}".into())],
            )?;
        }
    }
    if let (true, Some(dashboard)) = (dashboard_changed, dashboard.as_ref()) {
        tx.execute("UPDATE sheets SET dashboard = ?2 WHERE sheet_id = ?1", params![sheet_id, dashboard.to_string()])?;
    }
    if map_changed {
        tx.execute(
            "UPDATE google_links SET header_map = ?2 WHERE sheet_id = ?1",
            params![sheet_id, serde_json::to_string(&header_map).unwrap_or_else(|_| "{}".into())],
        )?;
    }
    // Read again from Google once it can be: only a table read before (one never read waits for its first Sync).
    Ok(read_from_google && link.is_some_and(|(_, synced, _)| synced.is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn columns_of(conn: &Connection, sheet_id: i64) -> Vec<Column> {
        let text: String = conn.query_row("SELECT columns FROM sheets WHERE sheet_id = ?1", [sheet_id], |row| row.get(0)).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    fn names(conn: &Connection, sheet_id: i64) -> Vec<String> {
        columns_of(conn, sheet_id).into_iter().map(|column| column.name).collect()
    }

    fn key_of(conn: &Connection, sheet_id: i64, name: &str) -> String {
        columns_of(conn, sheet_id).into_iter().find(|column| column.name == name).unwrap().key
    }

    fn header_map(conn: &Connection, sheet_id: i64) -> Map<String, Value> {
        let text: String = conn.query_row("SELECT header_map FROM google_links WHERE sheet_id = ?1", [sheet_id], |row| row.get(0)).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    fn cells(conn: &Connection, sheet_id: i64) -> Vec<Map<String, Value>> {
        let mut statement = conn.prepare("SELECT data FROM sheet_rows WHERE sheet_id = ?1 ORDER BY position").unwrap();
        statement
            .query_map([sheet_id], |row| Ok(serde_json::from_str::<Map<String, Value>>(&row.get::<_, String>(0)?).unwrap()))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    }

    fn setting(conn: &Connection, key: &str) -> Option<String> {
        conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| row.get(0)).optional().unwrap()
    }

    /// A column as 0.1.13 kept it (as JSON, the way the database has it).
    fn column(key: &str, name: &str, col_type: &str) -> Value {
        serde_json::json!({ "key": key, "name": name, "type": col_type })
    }

    fn add_table(conn: &Connection, sheet_id: i64, title: &str, key: &str, columns: Value, next_key: i64) {
        conn.execute(
            "INSERT INTO sheets (sheet_id, mac_id, title, template_key, columns, next_key) VALUES (?1, 1, ?2, ?3, ?4, ?5)",
            params![sheet_id, title, key, columns.to_string(), next_key],
        )
        .unwrap();
    }

    fn add_rows(conn: &Connection, sheet_id: i64, rows: &[Value]) {
        for (index, row) in rows.iter().enumerate() {
            conn.execute("INSERT INTO sheet_rows (sheet_id, position, data) VALUES (?1, ?2, ?3)", params![sheet_id, index as f64, row.to_string()])
                .unwrap();
        }
    }

    fn add_link(conn: &Connection, sheet_id: i64, tab: &str, header_map: Value) {
        conn.execute(
            "INSERT INTO google_links (sheet_id, spreadsheet_id, spreadsheet_title, tab_title, header_map, last_synced_at, last_row_count)
             VALUES (?1, 'farm-sheet', 'Farm', ?2, ?3, '2026-11-12 08:00:00', 2)",
            params![sheet_id, tab, header_map.to_string()],
        )
        .unwrap();
    }

    /// A database as 0.1.13 left it: Fertigation, Pruning and Pesticides made as Date, Zone, Note; Pruning linked to the farm's
    /// Pruning tab (its headers in words), Sync having added a column for each header the table had none for; Pesticides linked
    /// to the Fungicide tab, its `zone_plot` matched to Zone by hand and the rest left out; Fertigation never linked or filled.
    fn as_0_1_13_left_it() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let log = |extra: &[Value]| {
            let mut list = vec![column("c4", "ID", "number"), column("c1", "Date", "date"), column("c2", "Zone", "link"), column("c3", "Note", "text")];
            list[0]["auto"] = Value::Bool(true);
            list[2]["source"] = Value::String("'Zones'[Plot]".into());
            list.extend(extra.iter().cloned());
            Value::Array(list)
        };
        add_table(&conn, 7, "Fertigation", "fertigation", log(&[]), 5);
        add_table(
            &conn,
            8,
            "Pruning",
            "pruning",
            log(&[
                column("c5", "Zone Plot", "text"),
                column("c6", "Pruning Round", "number"),
                column("c7", "Round Name", "text"),
                column("c8", "Plants Eligible for Pruning", "number"),
                column("c9", "Applicable", "text"),
                column("c10", "Planned Date", "date"),
                column("c11", "Actual Date", "date"),
            ]),
            12,
        );
        add_rows(
            &conn,
            8,
            &[
                serde_json::json!({ "c4": "1", "c5": "A1", "c6": "1", "c7": "1st Pruning", "c8": "1555", "c9": "TRUE", "c10": "2026-07-08", "c11": "2026-07-08" }),
                serde_json::json!({ "c4": "2", "c5": "A5", "c6": "3", "c7": "3rd Pruning", "c8": "0", "c9": "FALSE" }),
            ],
        );
        add_link(
            &conn,
            8,
            "Pruning",
            serde_json::json!({
                "zone plot": "c5", "pruning round": "c6", "round name": "c7", "plants eligible for pruning": "c8",
                "applicable": "c9", "planned date": "c10", "actual date": "c11"
            }),
        );
        add_table(&conn, 9, "Pesticides", "pesticides", log(&[]), 5);
        add_rows(&conn, 9, &[serde_json::json!({ "c4": "1", "c2": "A1" })]);
        add_link(
            &conn,
            9,
            "Fungicide",
            serde_json::json!({
                "zone_plot": "c2", "application_round": "", "target_fungi": "", "date_applied": "", "active_ingredients": "", "dosage": ""
            }),
        );
        conn
    }

    #[test]
    fn plant_progress_gets_the_farm_sheet_s_header_groups_and_keeps_its_columns_and_values() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let mut list = vec![
            column("c13", "ID", "number"),
            column("c1", "Zone plot", "link"),
            column("c2", "Record date", "date"),
            column("c4", "Plant count", "number"),
            column("c8", "Replant date", "date"),
            column("c9", "Replant count", "number"),
            column("c10", "Dead plant", "number"),
            column("c7", "Status", "text"),
        ];
        list[0]["auto"] = Value::Bool(true);
        list[1]["source"] = Value::String("'Zones'[Plot]".into());
        add_table(&conn, 4, "Plant Progress", "zone-records", Value::Array(list), 14);
        add_rows(&conn, 4, &[serde_json::json!({ "c13": "1", "c1": "A1", "c2": "2026-06-08", "c4": "1615", "c8": "2026-06-19", "c9": "53", "c10": "73", "c7": "Cycle complete" })]);
        add_link(
            &conn,
            4,
            "Plant Progress",
            serde_json::json!({ "planting date": "c2", "total chili plants planted › number": "c4", "replanting plants › date": "c8", "replanting plants › plant no": "c9" }),
        );
        let before = header_map(&conn, 4);

        run(&mut conn).unwrap();

        let columns = columns_of(&conn, 4);
        let group_of = |name: &str| columns.iter().find(|column| column.name == name).unwrap().group.clone();
        assert_eq!(group_of("Plant count").as_deref(), Some("Total chili plants planted"));
        assert_eq!(group_of("Replant date").as_deref(), Some("Replanting plants"));
        assert_eq!(group_of("Replant count").as_deref(), Some("Replanting plants"));
        assert_eq!(group_of("Dead plant").as_deref(), Some("Plant dead after planting"));
        assert_eq!(group_of("Status"), None);
        // The same columns: keys, values and the Google link's headers are as they were, and nothing was added.
        assert_eq!(key_of(&conn, 4, "Plant count"), "c4");
        assert_eq!(key_of(&conn, 4, "Replant count"), "c9");
        assert_eq!(cells(&conn, 4)[0].get("c9").and_then(Value::as_str), Some("53"));
        assert_eq!(header_map(&conn, 4), before);
        assert!(columns.iter().filter(|column| column.name == "Plant count").count() == 1);
    }

    #[test]
    fn a_pruning_table_synced_by_0_1_13_keeps_its_values_under_the_template_s_columns() {
        let mut conn = as_0_1_13_left_it();
        run(&mut conn).unwrap();

        // The columns Sync added under the tab's names are the template's now, where they were; what the table lacked is added.
        assert_eq!(
            names(&conn, 8),
            ["ID", "Plan", "Date", "Zone", "Note", "Round", "Round Name", "Plants", "Applicable", "Planned Date"]
        );
        let columns = columns_of(&conn, 8);
        let of = |name: &str| columns.iter().find(|column| column.name == name).unwrap().clone();
        assert_eq!((of("Round").key.as_str(), of("Plants").key.as_str(), of("Applicable").col_type.as_str()), ("c6", "c8", "yesno"));
        // Its Zone Plot and Actual Date went into the Zone and Date it already had (they held nothing).
        let rows = cells(&conn, 8);
        assert_eq!(rows[0]["c2"], "A1");
        assert_eq!(rows[0]["c1"], "2026-07-08");
        assert!(!rows[0].contains_key("c5") && !rows[0].contains_key("c11"));
        // TRUE / FALSE under Applicable, written as a yes/no.
        assert_eq!((rows[0]["c9"].as_str(), rows[1]["c9"].as_str()), (Some("true"), Some("false")));
        assert_eq!(rows[0]["c8"], "1555");

        // The link fills the same columns from the same headers.
        let map = header_map(&conn, 8);
        assert_eq!(map["zone plot"], "c2");
        assert_eq!(map["actual date"], "c1");
        assert_eq!(map["plants eligible for pruning"], "c8");
        assert_eq!(map["planned date"], "c10");
        // …and it is read again from Google, so every cell is written as its column now wants it.
        assert_eq!(setting(&conn, RESYNC_KEY).as_deref(), Some("[8,9]"));
    }

    #[test]
    fn headers_left_out_for_want_of_a_column_fill_the_columns_the_update_adds() {
        let mut conn = as_0_1_13_left_it();
        run(&mut conn).unwrap();

        // (Steps 6 and 8 then gave Pesticides the Pesticide tab's columns, each after the template's column before it, the table's own
        // Note after them.)
        assert_eq!(
            names(&conn, 9),
            [
                "ID", "Date", "Zone", "Application", "Disease", "Planned date", "Days late", "Chemical", "Dose", "Unit", "Ingredient type", "Dose std",
                "Std unit", "Program", "Caretaker", "Situation", "Situation group", "Status", "Spray", "Note"
            ]
        );
        let map = header_map(&conn, 9);
        for (header, column) in [("application_round", "Application"), ("target_fungi", "Disease"), ("active_ingredients", "Chemical"), ("dosage", "Dose")] {
            assert_eq!(map[header].as_str(), Some(key_of(&conn, 9, column).as_str()), "{header}");
        }
        // Date was there all along: a header left out while it was there stays left out.
        assert_eq!(map["date_applied"], "");
        assert_eq!(map["zone_plot"], "c2");
    }

    #[test]
    fn a_table_never_linked_gets_the_template_s_columns_and_is_not_read() {
        let mut conn = as_0_1_13_left_it();
        run(&mut conn).unwrap();

        assert_eq!(
            names(&conn, 7),
            [
                "ID", "Planned date", "Date", "Zone", "Application", "Applied", "Fertilizer", "Planned quantity", "Planned unit", "Quantity", "Unit",
                "Planned std", "Applied std", "Std unit", "Status", "Days late", "Planting date", "Batch", "Caretaker", "Season", "Site", "Item",
                "Record", "Note"
            ]
        );
        let applied = columns_of(&conn, 7).into_iter().find(|column| column.name == "Applied").unwrap();
        assert_eq!(applied.col_type, "yesno");
        // New keys after the ones it had, never one handed out before.
        let keys: Vec<String> = columns_of(&conn, 7).into_iter().map(|column| column.key).collect();
        assert_eq!(
            keys,
            ["c4", "c5", "c1", "c2", "c6", "c7", "c8", "c9", "c10", "c11", "c12", "c13", "c14", "c15", "c16", "c17", "c18", "c19", "c20", "c21", "c22", "c23", "c24", "c3"]
        );
        let next: i64 = conn.query_row("SELECT next_key FROM sheets WHERE sheet_id = 7", [], |row| row.get(0)).unwrap();
        assert_eq!(next, 25);
    }

    #[test]
    fn it_runs_once() {
        let mut conn = as_0_1_13_left_it();
        run(&mut conn).unwrap();
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
        // A column the person takes off afterwards stays off.
        let mut columns = columns_of(&conn, 7);
        columns.retain(|column| column.name != "Quantity");
        conn.execute("UPDATE sheets SET columns = ?1 WHERE sheet_id = 7", [serde_json::to_string(&columns).unwrap()]).unwrap();
        let before: Vec<String> = (7..=9).flat_map(|id| names(&conn, id)).collect();
        run(&mut conn).unwrap();
        let after: Vec<String> = (7..=9).flat_map(|id| names(&conn, id)).collect();
        assert_eq!(before, after);
        assert!(!names(&conn, 7).contains(&"Quantity".to_string()));
    }

    /// The Mac this was made on: its tables already had the template's columns (put there by hand), but the Pruning tab's
    /// "Plants Eligible for Pruning" had become a column of its own beside the empty Plants, and Fertilizer's `applied`
    /// (TRUE/FALSE) went into Fertigation's Date.
    #[test]
    fn a_table_already_up_to_date_has_its_strays_folded_in_and_its_link_put_right() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let template = |key: &str, keys: &[&str]| {
            let columns = template::chili_template().into_iter().find(|sheet| sheet.key == key).unwrap().columns;
            let mut list: Vec<Value> = columns
                .into_iter()
                .filter(|column| column.name != "Applied" && column.name != "Plants Eligible for Pruning")
                // Nor what Fertigation has had since step 5 (the Fertilizer tab's row for each fertilizer).
                .filter(|column| !["Planned quantity", "Planned unit", "Unit", "Planned std", "Applied std", "Std unit", "Status", "Item", "Record"].contains(&column.name.as_str()))
                .map(|mut column| {
                    // As the table was made: before the new other names.
                    column.aliases.retain(|alias| !alias.to_lowercase().contains("eligible"));
                    if column.name == "Date" {
                        column.aliases.push("Applied".into());
                    }
                    serde_json::to_value(column).unwrap()
                })
                .collect();
            for (item, key) in list.iter_mut().zip(keys) {
                item["key"] = Value::String(key.to_string());
            }
            Value::Array(list)
        };
        add_table(&conn, 7, "Fertigation", "fertigation", template("fertigation", &["c4", "c1", "c2", "c5", "c6", "c7"]), 8);
        add_rows(&conn, 7, &[serde_json::json!({ "c4": "1", "c1": "Yes", "c2": "A1", "c5": "1" }), serde_json::json!({ "c4": "2", "c1": "No", "c2": "A1", "c5": "2" })]);
        add_link(&conn, 7, "Fertilizer", serde_json::json!({ "zone_plot": "c2", "application_round": "c5", "applied": "c1", "fertilizer_type": "c6", "quantity": "c7" }));
        let mut pruning = template("pruning", &["c4", "c5", "c2", "c6", "c7", "c8", "c9", "c10", "c11"]);
        pruning.as_array_mut().unwrap().push(column("c12", "Plants Eligible for Pruning", "number"));
        add_table(&conn, 8, "Pruning", "pruning", pruning, 13);
        add_rows(&conn, 8, &[serde_json::json!({ "c4": "1", "c2": "A1", "c12": "1555", "c9": "true" })]);
        add_link(&conn, 8, "Pruning", serde_json::json!({ "zone plot": "c2", "plants eligible for pruning": "c12", "applicable": "c9" }));

        run(&mut conn).unwrap();

        // Pruning: the stray's values in Plants, the stray gone, the header to Plants.
        assert!(!names(&conn, 8).contains(&"Plants Eligible for Pruning".to_string()));
        assert_eq!(cells(&conn, 8)[0]["c8"], "1555");
        assert_eq!(header_map(&conn, 8)["plants eligible for pruning"], "c8");
        // Fertigation: `applied` fills Applied, with the yes / no it had put in Date; Date answers to it no more.
        let applied = key_of(&conn, 7, "Applied");
        assert_eq!(header_map(&conn, 7)["applied"].as_str(), Some(applied.as_str()));
        let rows = cells(&conn, 7);
        assert_eq!((rows[0][&applied].as_str(), rows[1][&applied].as_str()), (Some("true"), Some("false")));
        assert!(!rows[0].contains_key("c1"));
        let date = columns_of(&conn, 7).into_iter().find(|column| column.name == "Date").unwrap();
        assert!(!date.aliases.iter().any(|alias| alias == "Applied"));
    }

    /// A Fertigation table as 0.1.16 left it once a Sync had read the Fertilizer tab's new layout (a row for each fertilizer of a
    /// plot's round): the template's columns as they were, empty, and beside them a column Sync made for each of the tab's
    /// headers, typed from what it read (an amount the tab shows as a date a date, one beside an empty formula text).
    #[test]
    fn fertigation_takes_the_fertilizer_tab_s_row_for_each_fertilizer() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let mut columns = vec![
            column("c4", "ID", "number"),
            column("c1", "Date", "date"),
            column("c2", "Zone", "link"),
            column("c5", "Application", "text"),
            column("c8", "Applied", "yesno"),
            column("c6", "Fertilizer", "text"),
            column("c7", "Quantity", "number"),
        ];
        columns[0]["auto"] = Value::Bool(true);
        columns[2]["source"] = Value::String("'Zones'[Plot]".into());
        let made_by_sync = [
            ("c9", "item_id", "number"),
            ("c10", "record_id", "number"),
            ("c11", "block", "text"),
            ("c12", "application_no", "number"),
            ("c13", "component", "text"),
            ("c14", "planned_qty", "number"),
            ("c15", "planned_unit", "text"),
            ("c16", "applied_qty", "text"),
            ("c17", "applied_unit", "text"),
            ("c18", "planned_qty_std", "date"),
            ("c19", "applied_qty_std", "text"),
            ("c20", "std_unit", "text"),
            ("c21", "item_status", "text"),
        ];
        columns.extend(made_by_sync.iter().map(|(key, name, col_type)| column(key, name, col_type)));
        add_table(&conn, 7, "Fertigation", "fertigation", Value::Array(columns), 22);
        add_rows(
            &conn,
            7,
            &[
                serde_json::json!({
                    "c4": "1", "c9": "1", "c10": "1", "c11": "A49", "c12": "1", "c13": "Fish", "c14": "5", "c15": "L", "c16": "5", "c17": "L",
                    "c18": "1900-01-04", "c19": "5", "c20": "L", "c21": "Applied"
                }),
                serde_json::json!({
                    "c4": "2", "c9": "2", "c10": "9", "c11": "A50", "c12": "3", "c13": "Urea", "c14": "1", "c15": "kg", "c18": "1", "c20": "kg", "c21": "Upcoming"
                }),
            ],
        );
        add_link(
            &conn,
            7,
            "Fertilizer",
            Value::Object(made_by_sync.iter().map(|(key, name, _)| (name.to_string(), Value::String(key.to_string()))).collect()),
        );
        // It has taken every step before this one.
        conn.execute("INSERT INTO settings (key, value) VALUES (?1, '4')", [STEP_KEY]).unwrap();

        run(&mut conn).unwrap();

        // Each of the tab's headers has the template's column, named as the farm says it: none is left under the tab's own name.
        let after = columns_of(&conn, 7);
        let template = template::chili_template().into_iter().find(|sheet| sheet.key == "fertigation").unwrap().columns;
        assert_eq!(after.len(), template.len(), "{:?}", names(&conn, 7));
        for item in template.iter().filter(|column| !column.auto) {
            let found: Vec<&Column> = after.iter().filter(|column| column.name == item.name).collect();
            assert_eq!(found.len(), 1, "{}", item.name);
            assert_eq!((&found[0].col_type, &found[0].aliases), (&item.col_type, &item.aliases), "{}", item.name);
        }
        // The block, the round, the fertilizer and what was applied went into the columns the table had for them (their keys
        // kept); the others are the columns Sync made, renamed and typed (an amount is a number again).
        let key = |name: &str| key_of(&conn, 7, name);
        assert_eq!((key("Zone"), key("Application"), key("Fertilizer"), key("Quantity")), ("c2".into(), "c5".into(), "c6".into(), "c7".into()));
        // In the template's order (what was applied beside its unit), not as Sync had added them.
        assert_eq!(
            names(&conn, 7),
            [
                "ID", "Planned date", "Date", "Zone", "Application", "Applied", "Fertilizer", "Planned quantity", "Planned unit", "Quantity", "Unit",
                "Planned std", "Applied std", "Std unit", "Status", "Days late", "Planting date", "Batch", "Caretaker", "Season", "Site", "Item",
                "Record", "Note"
            ]
        );
        assert_eq!((key("Planned quantity"), key("Planned std"), key("Status"), key("Item"), key("Record")), ("c14".into(), "c18".into(), "c21".into(), "c9".into(), "c10".into()));
        let rows = cells(&conn, 7);
        assert_eq!((rows[0]["c2"].as_str(), rows[0]["c5"].as_str(), rows[0]["c6"].as_str(), rows[0]["c7"].as_str()), (Some("A49"), Some("1"), Some("Fish"), Some("5")));
        assert_eq!((rows[1]["c2"].as_str(), rows[1]["c6"].as_str(), rows[1].get("c7")), (Some("A50"), Some("Urea"), None));
        assert!(["c11", "c12", "c13", "c16"].iter().all(|gone| !rows[0].contains_key(*gone)));
        // The link fills them from the same headers, and the table is read again (so the amounts are written as numbers).
        let map = header_map(&conn, 7);
        let filled = |header: &str| map[header].as_str().unwrap().to_string();
        assert_eq!((filled("block"), filled("application_no"), filled("component"), filled("applied_qty")), ("c2".into(), "c5".into(), "c6".into(), "c7".into()));
        assert_eq!((filled("planned_qty_std"), filled("item_status"), filled("item_id")), ("c18".into(), "c21".into(), "c9".into()));
        assert_eq!(setting(&conn, RESYNC_KEY).as_deref(), Some("[7]"));
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
    }

    /// A Pesticides table as 0.1.16 left it, read from the Fungicide tab: its seven columns, filled. Step 6 gives it the Pesticide
    /// tab's columns after them (in the template's order), keeps its keys and cells and its link's matches, and has the tab's
    /// headers (`block`, `round_no`, `applied_date`, `target`, `dosage_qty`…) answered by the columns it has.
    #[test]
    fn pesticides_take_the_pesticide_tab_s_columns_after_the_ones_they_had() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let mut columns = vec![
            column("c4", "ID", "number"),
            column("c2", "Zone", "link"),
            column("c5", "Application", "text"),
            column("c6", "Disease", "text"),
            column("c1", "Date", "date"),
            column("c7", "Chemical", "text"),
            column("c8", "Dose", "text"),
        ];
        columns[0]["auto"] = Value::Bool(true);
        columns[1]["source"] = Value::String("'Zones'[Plot]".into());
        add_table(&conn, 9, "Pesticides", "pesticides", Value::Array(columns), 9);
        add_rows(
            &conn,
            9,
            &[serde_json::json!({ "c4": "1", "c2": "A1", "c5": "1", "c6": "Anthracnose", "c1": "2026-07-12", "c7": "Mancozeb", "c8": "2.5 g/L" })],
        );
        add_link(
            &conn,
            9,
            "Fungicide",
            serde_json::json!({ "zone_plot": "c2", "application_round": "c5", "target_fungi": "c6", "date_applied": "c1", "active_ingredients": "c7", "dosage": "c8" }),
        );
        conn.execute("INSERT INTO settings (key, value) VALUES (?1, '5')", [STEP_KEY]).unwrap();

        run(&mut conn).unwrap();

        let template = template::chili_template().into_iter().find(|sheet| sheet.key == "pesticides").unwrap().columns;
        let after = columns_of(&conn, 9);
        assert_eq!(after.len(), template.len(), "{:?}", names(&conn, 9));
        // In the template's order, the ones it had where they were, the keys and the cells kept.
        assert_eq!(
            names(&conn, 9),
            [
                "ID", "Zone", "Application", "Disease", "Planned date", "Date", "Days late", "Chemical", "Dose", "Unit", "Ingredient type", "Dose std",
                "Std unit", "Program", "Caretaker", "Situation", "Situation group", "Status", "Spray"
            ]
        );
        let key = |name: &str| key_of(&conn, 9, name);
        assert_eq!((key("Zone"), key("Application"), key("Disease"), key("Date"), key("Dose")), ("c2".into(), "c5".into(), "c6".into(), "c1".into(), "c8".into()));
        let rows = cells(&conn, 9);
        assert_eq!((rows[0]["c2"].as_str(), rows[0]["c6"].as_str(), rows[0]["c8"].as_str()), (Some("A1"), Some("Anthracnose"), Some("2.5 g/L")));
        // Its link's matches stay, and the tab's own headers are answered by the columns now.
        let map = header_map(&conn, 9);
        assert_eq!((map["zone_plot"].as_str(), map["dosage"].as_str()), (Some("c2"), Some("c8")));
        for aliased in [("block", "Zone"), ("round_no", "Application"), ("target", "Disease"), ("applied_date", "Date"), ("dosage_qty", "Dose")] {
            let column = after.iter().find(|column| column.name == aliased.1).unwrap();
            assert!(names_of(column).contains(aliased.0), "{} answers to {}", aliased.1, aliased.0);
        }
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
    }

    /// The farm sheet of 2026-11-27 names a plot's zone (ZONE1) `zone` beside its `block` (the plot), and `zone` is the Zone column's
    /// own name. Step 8 has both links leave it out: Fertigation's, which had never seen it; Pesticides', whose read had put it in
    /// the plot column (so it is read again).
    #[test]
    fn the_tabs_zone_header_is_left_out_so_block_fills_the_plot() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let table = |id: i64, title: &str, key: &str| {
            let mut columns = vec![column("c4", "ID", "number"), column("c2", "Zone", "link"), column("c5", "Application", "text")];
            columns[0]["auto"] = Value::Bool(true);
            columns[1]["source"] = Value::String("'Zones'[Plot]".into());
            add_table(&conn, id, title, key, Value::Array(columns), 10);
        };
        table(7, "Fertigation", "fertigation");
        table(9, "Pesticides", "pesticides");
        add_link(&conn, 7, "Fertilizer", serde_json::json!({ "block": "c2", "application_no": "c5" }));
        add_link(&conn, 9, "Pesticide", serde_json::json!({ "Zone": "c2", "round_no": "c5" }));
        conn.execute("INSERT INTO settings (key, value) VALUES (?1, '7')", [STEP_KEY]).unwrap();

        run(&mut conn).unwrap();

        let map7 = header_map(&conn, 7);
        assert_eq!((map7["zone"].as_str(), map7["block"].as_str()), (Some(""), Some("c2")));
        // The header it had read into the plot is left out, under the name it was remembered by.
        let map9 = header_map(&conn, 9);
        assert_eq!(map9["Zone"].as_str(), Some(""));
        assert!(!map9.contains_key("zone"));
        // Both tables are read again (their columns changed; Pesticides' plot also held the zone's name).
        let resync: Vec<i64> = serde_json::from_str(&setting(&conn, RESYNC_KEY).unwrap()).unwrap();
        assert!(resync.contains(&7) && resync.contains(&9), "{resync:?}");
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
    }

    /// The Zone Measurement table and its link as a real database has them (2026-11-27): Zone and Zone number worked out by formula,
    /// so the farm tab's "Zone name" and "Zone #" (under its title row) were left out.
    #[test]
    fn zone_measurement_zone_and_zone_number_become_links_to_zones_and_take_the_tab_s_columns() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let columns: Value = serde_json::from_str(r#"[{"key": "c18", "name": "ID", "type": "number", "required": false, "aliases": ["Id", "No", "No."], "auto": true}, {"key": "c1", "name": "Zone plot", "type": "link", "source": "'Zones'[Plot]", "required": true}, {"key": "c10", "name": "Zone", "type": "formula", "formula": "=IF([Zone plot]=\"\",\"\",LOOKUP('Zones'[Zone],'Zones'[Plot],[Zone plot],\"\"))", "required": false}, {"key": "c11", "name": "Zone number", "type": "formula", "formula": "=IF([Zone plot]=\"\",\"\",LOOKUP('Zones'[Zone number],'Zones'[Plot],[Zone plot],\"\"))", "required": false}, {"key": "c12", "name": "Area in plan", "type": "number", "unit": "m²", "required": false, "min": 0.0}, {"key": "c13", "name": "Actual width", "type": "number", "unit": "m", "required": false, "aliases": ["Width", "Width (m)"], "min": 0.0}, {"key": "c14", "name": "Actual length", "type": "number", "unit": "m", "required": false, "aliases": ["Length", "Length (m)"], "min": 0.0}, {"key": "c15", "name": "Actual area", "type": "formula", "unit": "m²", "formula": "=IF(OR([Actual width]=\"\",[Actual length]=\"\"),\"\",ROUND([Actual width]*[Actual length],2))", "required": false, "aliases": ["Area", "Area (m²)"]}, {"key": "c16", "name": "Measure error", "type": "formula", "unit": "m²", "formula": "=IF(OR([Actual width]=\"\",[Actual length]=\"\",[Area in plan]=\"\"),\"\",ROUND([Actual width]*[Actual length]-[Area in plan],2))", "required": false}, {"key": "c17", "name": "Error %", "type": "formula", "formula": "=IF(OR([Actual width]=\"\",[Actual length]=\"\",[Area in plan]=\"\",[Area in plan]=0),\"\",ROUND((ROUND([Actual width]*[Actual length],2)-[Area in plan])/[Area in plan]*100,2))", "required": false}, {"key": "c9", "name": "Note", "type": "text", "required": false}]"#).unwrap();
        add_table(&conn, 2, "Zone Measurement", "zone-measurement", columns, 19);
        let before: Map<String, Value> = serde_json::from_str(r#"{"planting plan for mali and daineang chilli in damnak trayoeng, pursat › # of each plot": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › actual planting plot #": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › actual planting plot # › zone_plot": "c1", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › no": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › plot #": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › actual › area (m2)": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › actual › length(m)": "c14", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › actual › width (m)": "c13", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › in plan › area (m2)": "c12", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › actual area(ha)": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › est plant grow": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › number plants planted": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › status": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › ចំនួនរង": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › ចំនួនរន្ធ": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › total area (m2) › measuremnet error › ចំនួនរន្ធ / រង": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › zone #": "", "planting plan for mali and daineang chilli in damnak trayoeng, pursat › zone name": ""}"#).unwrap();
        add_link(&conn, 2, "Zone Measurement", Value::Object(before.clone()));
        add_rows(&conn, 2, &[serde_json::json!({ "c1": "A61", "c12": "120" })]);
        conn.execute("INSERT INTO settings (key, value) VALUES (?1, '8')", [STEP_KEY]).unwrap();

        run(&mut conn).unwrap();

        let after = columns_of(&conn, 2);
        let by = |name: &str| after.iter().find(|column| column.name == name).unwrap().clone();
        // Same keys and places, now picked from Zones, with no formula left behind.
        assert_eq!((by("Zone").key.as_str(), by("Zone").col_type.as_str(), by("Zone").source.as_deref()), ("c10", "link", Some("'Zones'[Zone]")));
        assert_eq!(
            (by("Zone number").key.as_str(), by("Zone number").col_type.as_str(), by("Zone number").source.as_deref()),
            ("c11", "link", Some("'Zones'[Zone number]"))
        );
        assert!(by("Zone").formula.is_none() && by("Zone number").formula.is_none());
        assert_eq!(names(&conn, 2)[..4], ["ID", "Zone plot", "Zone", "Zone number"]);
        // The tab's zone name and zone # fill them; every other header stays where it was.
        let map = header_map(&conn, 2);
        let title = "planting plan for mali and daineang chilli in damnak trayoeng, pursat";
        assert_eq!(map[&format!("{title} › zone name")].as_str(), Some("c10"));
        assert_eq!(map[&format!("{title} › zone #")].as_str(), Some("c11"));
        for (header, key) in &before {
            if !header.ends_with("› zone name") && !header.ends_with("› zone #") {
                assert_eq!(&map[header], key, "{header}");
            }
        }
        // Nothing typed is lost.
        assert_eq!(cells(&conn, 2)[0]["c12"].as_str(), Some("120"));
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
    }

    /// A step tried on a copy of a real database before it ships (never the one the app has open): what each table of the
    /// templates named in `UKMAC_TABLES` has after it. `UKMAC_DB=copy.db UKMAC_TABLES=fertigation cargo test a_copy -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn a_copy_of_a_real_database_takes_the_steps() {
        let path = std::env::var("UKMAC_DB").expect("UKMAC_DB");
        let wanted = std::env::var("UKMAC_TABLES").unwrap_or_default();
        let mut conn = Connection::open(path).unwrap();
        println!("step before: {:?}", setting(&conn, STEP_KEY));
        run(&mut conn).unwrap();
        println!("step after: {:?}, read again: {:?}", setting(&conn, STEP_KEY), setting(&conn, RESYNC_KEY));
        let sheets: Vec<(i64, String)> = conn
            .prepare("SELECT sheet_id, template_key FROM sheets WHERE template_key IS NOT NULL ORDER BY sheet_id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        for (sheet_id, key) in sheets.into_iter().filter(|(_, key)| wanted.split(',').any(|item| item.trim() == key)) {
            println!("{key} ({sheet_id})");
            for column in columns_of(&conn, sheet_id) {
                println!("  {} | {} | {} | {:?}", column.key, column.name, column.col_type, column.aliases);
            }
            let linked: Option<String> = conn.query_row("SELECT header_map FROM google_links WHERE sheet_id = ?1", [sheet_id], |row| row.get(0)).optional().unwrap();
            println!("  link: {linked:?}");
            println!("  first row: {:?}", cells(&conn, sheet_id).first());
        }
    }

    #[test]
    fn a_dashboard_reading_a_folded_column_reads_the_column_it_went_into() {
        let mut conn = as_0_1_13_left_it();
        conn.execute(
            "UPDATE sheets SET dashboard = ?1 WHERE sheet_id = 8",
            [serde_json::json!({ "kpis": [{ "column": "c11", "label": "Last pruning" }], "summaries": [{ "groupBy": "c5" }] }).to_string()],
        )
        .unwrap();
        run(&mut conn).unwrap();
        let text: String = conn.query_row("SELECT dashboard FROM sheets WHERE sheet_id = 8", [], |row| row.get(0)).unwrap();
        let dashboard: Value = serde_json::from_str(&text).unwrap();
        // Actual Date (c11) went into Date (c1), Zone Plot (c5) into Zone (c2).
        assert_eq!(dashboard["kpis"][0]["column"], "c1");
        assert_eq!(dashboard["kpis"][0]["label"], "Last pruning");
        assert_eq!(dashboard["summaries"][0]["groupBy"], "c2");
    }

    /// Something unexpected in a database (here a table the step reads is missing) never keeps the app from opening: the
    /// step is left untaken, to be tried again next time.
    #[test]
    fn a_step_that_fails_leaves_the_database_opening_and_is_tried_again() {
        let path = std::env::temp_dir().join(format!("ukmac-upgrade-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let conn = db::open(&path).unwrap();
            conn.execute("DELETE FROM settings WHERE key = ?1", [STEP_KEY]).unwrap();
            conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
            conn.execute("INSERT INTO sheets (mac_id, title, template_key) VALUES (1, 'Pruning', 'pruning')", []).unwrap();
            conn.execute_batch("PRAGMA foreign_keys = OFF; DROP TABLE google_links;").unwrap();
        }
        let conn = db::open(&path).unwrap();
        assert_eq!(setting(&conn, STEP_KEY), None);
        drop(conn);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }

    #[test]
    fn a_new_database_has_nothing_to_do() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        run(&mut conn).unwrap();
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
        assert_eq!(setting(&conn, RESYNC_KEY), None);
    }

    /// Harvest as Sync left it on the farm's Mac: "Main file link:" a column of its own, empty in every row, the tab no longer
    /// having it; and another table's column of that name, which the step doesn't name.
    fn harvest_with_a_main_file_link() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        // The template's other steps are behind it already.
        conn.execute("INSERT INTO settings (key, value) VALUES (?1, '2')", [STEP_KEY]).unwrap();
        let mut harvest: Vec<Value> = template::chili_template()
            .into_iter()
            .find(|sheet| sheet.key == "harvest")
            .unwrap()
            .columns
            .into_iter()
            .enumerate()
            .map(|(at, mut column)| {
                column.key = format!("c{}", at + 1);
                serde_json::to_value(column).unwrap()
            })
            .collect();
        let link_key = format!("c{}", harvest.len() + 1);
        harvest.push(column(&link_key, "Main file link:", "text"));
        add_table(&conn, 10, "Harvest", "harvest", Value::Array(harvest), 20);
        add_rows(&conn, 10, &[serde_json::json!({ "c2": "A1", &link_key: "" }), serde_json::json!({ "c2": "A2" })]);
        add_link(&conn, 10, "Harvest", serde_json::json!({ "zone plot": "c2" }));
        add_table(&conn, 11, "Zone Measurement", "zone-measurement", Value::Array(vec![column("c1", "Main file link:", "text")]), 2);
        conn
    }

    #[test]
    fn harvest_loses_its_empty_main_file_link_and_its_tab_leaves_that_header_out() {
        let mut conn = harvest_with_a_main_file_link();
        let link_key = key_of(&conn, 10, "Main file link:");
        let before = names(&conn, 10);
        run(&mut conn).unwrap();
        let after = names(&conn, 10);
        assert!(!after.contains(&"Main file link:".to_string()));
        assert_eq!(after.len(), before.len() - 1);
        assert!(cells(&conn, 10).iter().all(|row| !row.contains_key(&link_key)));
        assert_eq!(cells(&conn, 10)[0]["c2"], "A1");
        // A tab that still has the header doesn't bring the column back; what the link matched stays.
        assert_eq!(header_map(&conn, 10)["main file link:"], "");
        assert_eq!(header_map(&conn, 10)["zone plot"], "c2");
        // Nothing to read again, and another table's column of that name is its own business (Zone Measurement keeps it beside
        // the columns its own step gives it).
        assert_eq!(setting(&conn, RESYNC_KEY), None);
        assert!(names(&conn, 11).contains(&"Main file link:".to_string()));
    }

    #[test]
    fn a_main_file_link_with_something_in_it_stays() {
        let mut conn = harvest_with_a_main_file_link();
        let link_key = key_of(&conn, 10, "Main file link:");
        conn.execute("UPDATE sheet_rows SET data = json_set(data, '$.' || ?1, 'https://drive/x') WHERE sheet_id = 10", [&link_key]).unwrap();
        run(&mut conn).unwrap();
        assert!(names(&conn, 10).contains(&"Main file link:".to_string()));
        assert_eq!(setting(&conn, STEP_KEY).as_deref(), Some(&*STEPS.len().to_string()));
    }

    #[test]
    fn names_are_matched_as_the_app_matches_headers() {
        assert_eq!(normalize("  Plants   Eligible for Pruning "), "plants eligible for pruning");
        assert_eq!(normalize("\u{feff}Variety name *"), "variety name");
        assert_eq!(normalize("Healthy›Total number  ›  %"), "healthy › total number › %");
    }
    #[test]
    fn plant_progress_replant_date_and_count_that_a_connect_crossed_are_put_the_right_way_round() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_for_tests(&mut conn);
        conn.execute("INSERT INTO macs (mac_uuid, mac_name, mac_code) VALUES ('u', 'Pursat', 'MAC-001')", []).unwrap();
        let mut list = vec![
            column("c13", "ID", "number"),
            column("c1", "Zone plot", "link"),
            column("c2", "Record date", "date"),
            column("c4", "Plant count", "number"),
            column("c8", "Replant date", "date"),
            column("c9", "Replant count", "number"),
            column("c10", "Dead plant", "number"),
            column("c7", "Status", "text"),
        ];
        list[0]["auto"] = Value::Bool(true);
        list[1]["source"] = Value::String("'Zones'[Plot]".into());
        add_table(&conn, 4, "Plant Progress", "zone-records", Value::Array(list), 14);
        // As the farm sheet's tab was paired: the date to the count's column, the plant number to the date's.
        add_link(
            &conn,
            4,
            "Plant Progress",
            serde_json::json!({ "planting date": "c2", "total chili plants planted › number": "c4", "replanting plants › date": "c9", "replanting plants › plant no": "c8", "plant dead after palnting › #": "c10" }),
        );
        conn.execute("UPDATE google_links SET last_synced_at = '2026-11-19 03:00:00' WHERE sheet_id = 4", []).unwrap();

        run(&mut conn).unwrap();

        let map = header_map(&conn, 4);
        assert_eq!(map["replanting plants › date"], "c8");
        assert_eq!(map["replanting plants › plant no"], "c9");
        // The rest stays, and the table is read again to fill the columns the right way round.
        assert_eq!(map["planting date"], "c2");
        assert_eq!(map["plant dead after palnting › #"], "c10");
        assert!(setting(&conn, RESYNC_KEY).unwrap().contains('4'));
    }

}
