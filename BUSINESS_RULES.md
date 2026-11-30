# UKMAC Monitoring: Business Rules

This is the logic of the UKMAC Monitoring desktop app, written in plain words so it can be drawn and explained to people who don't work with code.

**How to use this document:** each section has numbered rules and one small diagram to start from.
- **"If … then … otherwise …"** in a rule becomes a **diamond** (a question) with two arrows coming out of it.
- **"When …"** becomes a **box** (a step).
- Every diagram is under 10 boxes, so each one fits on a single slide or sheet of paper.

---

## Words used here

| Word | Meaning |
|---|---|
| **MAC** | One farm, for example the Pursat farm, code `MAC-001` |
| **Table** | One list of records for a farm, like a sheet in Excel (Zones, Harvest, QA/QC…) |
| **Zone** | A large area of the farm, for example Zone A or Zone B |
| **Plot** | One small piece of land inside a zone, for example `A14`. Most records are about one plot |
| **Batch** | One delivery of seedlings from the nursery |
| **DAT** | "Days After Transplant": days counted from the day a plot was planted |
| **Google Sheet** | Where the farm's real data is kept. The app reads it but **never changes it** |
| **Key** | A long line of text that lets someone open the same farm on another computer |

---

## The server version (branch `server_main`)

In the server version the farm's data is kept on the **UKMAC server**, not in Google Sheets. These rules replace sections 1, 2 and 4c below, and the Google lines of sections 9 and 10. Everything else stays as written.

- **S1** A person signs in **in Settings** with the server's address, their email and their password. There is no sign-up: an admin makes the account on the server. The app never keeps the password.
- **S2** **If** nobody is signed in, **then** the home page shows "Sign in to the UKMAC server", with a button to Settings.
- **S3** After sign-in, a person sees **only the farms the server gives their account**. This computer keeps a copy of them, so they can be **read without internet**.
- **S4** The copy is **brought up to date from the server**:
  - at start, and after sign-in
  - every 2 minutes while the app is open
  - when the window comes to the front
  - with **Sync now**

  It is **not** brought up to date while a change is being saved, or while a table is open in the sheet view to be edited. That happens once the save is done or the sheet view is closed.
- **S5** Every change goes **to the server first**. Only what the server accepts is kept. Without internet nothing can be changed.
- **S6** **If** the server refuses a change, **then** the toast says why ("Not saved: …") and the table shows what the server has. This happens, for example, when someone else changed the same row meanwhile.
- **S7** What a person may do depends on their **role on the farm**. The app hides what the role doesn't allow, and the server checks every change again.

  | Role | Rows | Tables, columns, import, the farm itself |
  |---|---|---|
  | Admin | add, change, delete, reorder | everything (only an admin makes a new farm) |
  | Farm staff | add, change and delete (their own rows) | no |
  | Manager | read only | no |
  | Visitor, developer | the farm shows without tables: "Your role on this farm doesn't include its tables." | no |

- **S8** Not in the server version: Google sign-in and Google Sheets, keys and `.ukmac` files to open a farm, and claiming older farms. Excel import, PDF and Excel export, Power BI, the AI chat, weather, the Zone Map, the Data Check and the dashboards stay.

---

## 1. Who can see which farm

**Rules**

- **R1.1** When the app opens and **nobody is signed in with Google**, it shows nothing about any farm. The only thing on screen is "Sign in to open your MACs".
- **R1.2** After sign-in, a person sees **only the farms given to their Google account**. Other farms on the same computer stay hidden.
- **R1.3** A farm is given to an account when:
  - that account **created** the farm, or
  - that account **opened the farm from a key** (see section 2).
- **R1.4** Every action is checked: opening a farm, a table, a row or an import. **If** the farm is not given to the signed-in account, **then** the app refuses with "That MAC isn't available to this Google account."
- **R1.5** **Older farms** were made before accounts existed. When the app was first updated, they went to the account signed in at that moment. An older farm nobody has taken can be claimed by an account **only if** that account can open the farm's Google Sheets.
- **R1.6** The app only **reads** Google Sheets and never writes to them. Google decides who may read each sheet.
- **R1.7** If Google stops accepting the sign-in (the person removed the app's access, or the sign-in expired), the person is **signed out**.

> This lock works inside the app. The data file on the computer is not encrypted.

```mermaid
flowchart TD
    A["Open the app"] --> B{"Signed in with Google?"}
    B -- "No" --> C["Show the sign-in page only. No farms."]
    B -- "Yes" --> D["Find the farms given to this account"]
    D --> E{"Any farms?"}
    E -- "No" --> F["Empty list: create a farm or paste a key"]
    E -- "Yes" --> G["Show only this account's farms"]
    G --> H{"Person opens a farm or table"}
    H --> I{"Is it given to this account?"}
    I -- "Yes" --> J["Open it"]
    I -- "No" --> K["Refuse: not available to this account"]
```

---

## 2. Sharing a farm with someone else (key or `.ukmac` file)

**Rules**

- **R2.1** A farm can be copied as a **key** (a line of text to paste) or saved as a **`.ukmac` file**.
- **R2.2** The key or file holds **the farm's setup only**: its tables, columns, dashboards, and which Google Sheet each table reads from.
  - It holds **no records**.
  - It holds **no farm location**.
  - It holds **no sign-in details**.
- **R2.3** The key is scrambled, so nobody can read or change it on the way.
- **R2.4** To open a key, the person **must be signed in**.
- **R2.5** Before anything is added, the app checks that the person's Google account **can open every Google Sheet** the key points to.
  - **If** even one sheet can't be opened, **then nothing is added**: "No access… ask the owner to share the sheet with this account."
  - **If** Google can't be reached (no internet), **then nothing is added** either.
- **R2.6** After the check passes, the records are **read from Google**. A table that is not linked to a Google Sheet arrives **empty**.
- **R2.7** **If** this computer already has the same farm, the person chooses one:
  - **replace** their own copy, or
  - **add** it next to the one they have.

  If its code is already taken on this computer, the added farm gets a **new code**.
- **R2.8** **If** the key was made with a different version of the app, **then** it is refused. Both computers should update the app and copy the key again.

```mermaid
flowchart TD
    A["Owner copies the farm as a key"] --> B["Key = setup and Google links, no records"]
    B --> C["Receiver signs in and pastes the key"]
    C --> D{"Can this Google account open every linked sheet?"}
    D -- "No" --> E["Refuse. Nothing is added."]
    D -- "Yes" --> F{"Is this farm already on this computer?"}
    F -- "Yes" --> G["Choose: replace my copy, or add beside it"]
    F -- "No" --> H["Add the farm to this account"]
    G --> H
    H --> I["Read the records from Google Sheets"]
```

---

## 3. Creating a new farm

**Rules**

- **R3.1** A farm needs a **name** and a **code**. The code must be **unique**: "MAC-001" and "mac-001" count as the same code.
- **R3.2** Location, latitude/longitude, start/end date and a note are optional.
  - Without latitude/longitude there is **no satellite map** and **no weather**.
- **R3.3** A new chili farm automatically gets the **15 chili tables**:
  - **Setup:** Zones, Zone Measurement
  - **Nursery:** Batch, Nursery Progress
  - **Planting:** Zone Records (some farms call it *Plant Progress*), Soil Preparation, Irrigation, Fertigation, Pruning, Pesticides, Harvest
  - **QA/QC:** QA/QC Management, Planting Date
  - **Inventory:** Inventory Management
  - **Operational:** Finance & Accounting
- **R3.4** The farm is given to the account that created it (R1.3).
- **R3.5** **Deleting a farm** asks first: "Delete …, its tables and rows? This can't be undone." Its tables, records, import history and Google links are all removed.

**Fill the tables in this order.** Some columns are pick-lists that only offer values from another table, so that other table must be filled first.

```mermaid
flowchart LR
    Z["1. Zones (every plot)"] --> N["3. Nursery Progress"]
    B["2. Batch (batch number, variety)"] --> N
    Z --> R["4. Zone Records and Planting Date"]
    B --> R
    R --> Q["5. QA/QC Management"]
    R --> D["5. Soil, Irrigation, Fertigation, Pruning, Pesticides, Harvest"]
```

---

## 4. How data gets into a table

There are three ways: **typing**, **Excel import** and **Google Sheets sync**.

### 4a. Typing and table rules

- **R4.1** A **required** column must have a value.
- **R4.2** A **pick-list** column only offers values that exist in its source table. For example, *Zone plot* only offers plots from **Zones**.
- **R4.3** **Formula** columns are worked out by the app and are never typed. Examples: *Dead plant = 20 − Live plant* and *Yield per plant = Harvested ÷ Total plant*.
- **R4.4** A value that doesn't fit its column (text in a number column, a wrong date) is **kept, but shown in red** so it can be fixed.
- **R4.5** Deleting a column deletes **everything in that column**.
- **R4.6** Automatic ID numbers are **never reused**, even after a row is deleted.

### 4b. Importing from Excel

- **R4.7** An import has **4 steps**:
  1. Say where the headers and data are.
  2. Match the file's columns to the table's columns.
  3. Check every row.
  4. Import.
- **R4.8** Every row is **checked before anything is saved**. The checks look for wrong dates, wrong numbers, zones that aren't in Zones, and missing required values.
- **R4.9** The import **stops at step 2** **if**:
  - **no column at all** is matched, or
  - a header is not plain text, or
  - the file has no rows, or
  - the file has more than **5,000 rows**.

  A required column that the file doesn't have does **not** stop the import. Every row is just marked "This column needs a value".
- **R4.10** Rows with problems are **left out** by default. The person can tick "import them too", and they then show red in the table.
- **R4.11** The person chooses **Add after the rows there now** or **Replace them** (the old rows are deleted).
- **R4.12** **Every import can be undone.** Undo removes exactly the rows that import brought in.

```mermaid
flowchart TD
    A["Pick an Excel file"] --> B["Step 1: where are the headers and data?"]
    B --> C["Step 2: match columns"]
    C --> D{"At least one column matched, and 5,000 rows or fewer?"}
    D -- "No" --> C
    D -- "Yes" --> E["Step 3: check every row"]
    E --> F{"Import rows with problems too?"}
    F -- "No" --> G["Leave them out"]
    F -- "Yes" --> H["Keep them, shown red"]
    G --> I{"Add or Replace?"}
    H --> I
    I --> J["Save. Can be undone later."]
```

### 4c. Google Sheets sync

- **R4.13** A table can be linked to **one tab** of a Google Sheet.
- **R4.14** A **Sync** **replaces** all the table's records with the tab's records.
  - Changes typed in the app to synced records are **lost at the next Sync**.
  - Correct the data **in the Google Sheet**, not in the app.
- **R4.15** While the app is open and signed in, it **checks by itself** whether each linked sheet has changed, and re-reads the ones that did.
- **R4.16** A table open in the full sheet view is **not re-read until it is closed**, so the two don't overwrite each other.
- **R4.17** **No internet:** every table keeps the last records it read. When the internet comes back, the app catches up by itself.
- **R4.18** A sheet that failed to be read is not retried until it changes again.
- **R4.19** A renamed column **keeps filling** from the same Google header.
- **R4.20** Limits: 15 MB per file and 5,000 rows per tab.

```mermaid
flowchart TD
    A["App open and signed in"] --> B["Every so often: did the Google Sheet change?"]
    B --> C{"Changed since the last read?"}
    C -- "No" --> B
    C -- "Yes" --> D{"Is the table open in the sheet view?"}
    D -- "Yes" --> E["Wait until it is closed"]
    D -- "No" --> F{"Internet OK?"}
    E --> F
    F -- "No" --> G["Keep the last records. Try again when online."]
    F -- "Yes" --> H["Replace the table's rows with the tab's rows"]
```

---

## 5. A plant's life: the 10 QA/QC stages

Each QA/QC record is **one plot**, and its **Date is the planting date**. Every stage is a fixed number of days after that date.

| # | Stage | When (days after planting) |
|---|---|---|
| 1 | Transplant | Day 0 |
| 2 | Establishment | Day 7 |
| 3 | Vegetative | Day 30 |
| 4 | Flowering | Day 45 |
| 5 | Fruit set | Day 60 |
| 6 | First Harvest | Day 75 |
| 7 | Maturity | Day 75 and after |
| 8 | Harvest | Day 75 to 150 |
| 9 | Plant Health | Day 75 to 150 |
| 10 | End of Cycle | Day 150 |

**Rules**

- **R5.1** A stage's date **stays blank until that day arrives**. Stages 1 to 3 show **3 days early**, so the team can prepare.
- **R5.2** Each check counts a **sample of 20 plants**, so *Dead plant = 20 − Live plant*.
- **R5.3** **Harvest window** = planting date + 75 days to planting date + 150 days.

```mermaid
flowchart LR
    S1["Day 0: Transplant"] --> S2["Day 7: Establishment"] --> S3["Day 30: Vegetative"] --> S4["Day 45: Flowering"] --> S5["Day 60: Fruit set"] --> S6["Day 75: First harvest"] --> S8["Day 75-150: Harvest rounds"] --> S10["Day 150: End of cycle"]
```

---

## 6. Farm progress and the Zone Map

### 6a. What kind of plot is it?

- **R6.1** Each plot in **Zones** is one of these:
  - **In use**: a normal chili plot
  - **Not in use**: the status says unused, not use, not usable or blocked
  - **Water**
  - **Greenhouse**: any zone named "Greenhouse…"
- **R6.2** Only **in-use** plots count as **active plots**.
- **R6.3** A plot is **Planted** when it has **at least one record in Zone Records**. Otherwise it is **Not planted yet**.
- **R6.4** A plot is **Harvested** when the Harvest table has a picking from it.
- **R6.5** The Zone Map shows 5 totals: **Plots, Planted, Not planted yet, Not in use, Water**.

### 6b. Progress of each table (shown in the side menu)

- **R6.6** **If** nothing is entered, **then** the status is **Not started**.
- **R6.7** **Once-per-plot tables** (Zone Records, Planting Date) show the **% of active plots that have a record**. The status is **Done** when every active plot has one.
- **R6.8** **Tables of planned rounds** (Fertigation, Pruning…) show the **% of rounds done**:
  - A round is **done** when its date is filled in, or "Applied" is ticked, or its status says Applied/Done/Completed.
  - A blank round counts as **skipped** if a later round of the same plot is done.
  - Rounds marked **not applicable** are left out.
  - A round is **late** when its planned date has passed and it isn't done, or its status says Missed/Overdue.
  - The status is **Done** when no round is left to do.
- **R6.9** **Other tables** (Harvest, Nursery, QA/QC) show **In progress** while they have records. There is no plan to measure them against.
- **R6.10** The app never shows "100%". It shows **Done** instead.

```mermaid
flowchart TD
    A["Look at a table"] --> B{"Anything entered?"}
    B -- "No" --> C["Not started"]
    B -- "Yes" --> D{"What kind of table?"}
    D -- "Once per plot" --> E{"Every active plot has a record?"}
    E -- "Yes" --> F["Done"]
    E -- "No" --> G["In progress: % of plots"]
    D -- "Planned rounds" --> H{"Any round left to do?"}
    H -- "No" --> F
    H -- "Yes" --> I["In progress: % of rounds, plus how many are late"]
    D -- "Other log" --> J["In progress"]
```

---

## 7. QA/QC traffic lights (Green / Yellow / Red)

Each stage's measurements are compared with the farm's growing standard. Every check gets a colour and an action to take.

| Stage | Check | 🟢 Green | 🟡 Yellow | 🔴 Red | Action if Red |
|---|---|---|---|---|---|
| 1 | Seedling leaf stage | Most plants have 4–5 leaves | Most have 3 or more than 5 | Most diseased | — |
| 1 | Seedling health | Most healthy | Most medium | Most wilted | — |
| 2 | Plant survival (live ÷ 20) | 95% or more | 90–94% | under 90% | — |
| 2 | New growth (upright plants) | 90% or more | 70–89% | under 70% | — |
| 3 | Vigor score (1–5) | 4 or more | 3 to under 4 | under 3 | — |
| 3 | Height, canopy, branches | no more than 10% below batch average | 10–20% below | more than 20% below | — |
| 4 | Plants flowering | 90% or more | 70–89% | under 70% | — |
| 4 | Flowers per plant | no more than 10% below batch average | 10–20% below | more than 20% below | — |
| 5 | Fruit orientation (largest group) | 90% or more | 70–89% | under 70% | Rogue mutated/virus plants |
| 5 | Fruit shape (largest group) | 90% or more | 70–89% | under 70% | Rogue off-type fruits |
| 5 | Young fruits per plant ⚠ | see note | | | Spray retention + pest control |
| 6 | First harvest timing | within 2 days of Day 75 | within 7 days | more than 7 days off | Investigate crop failure |
| 6 | Fruit length (standard) | 6.5–7.8 cm | within 10% of that range | further out | Investigate stress/seed |
| 6 | Fruit diameter (standard) | 1.1–1.2 cm | within 10% of that range | further out | Check roots |
| 7 | Fruit colour (share red) | 80% or more | 60–79% | under 60% | — |
| 8 | Marketable fruit (kg) | 90% or more | 80–89% | under 80% | Severe quality failure |
| 8 | Yield per plant | 1.5 kg or more | 1.2–1.49 kg | under 1.2 kg | Heavy booster spray |
| 9 | Pest/disease, weeks 1–10 | 5% or less | 5–15% | over 15% | Emergency spray |
| 9 | Pest/disease, weeks 11–21 | 5% or less | 5–15% | over 15% | Emergency spray |
| 10 | Final yield per plant | 1.5 kg or more | 1.275–1.49 kg | under 1.275 kg | — |

**Rules**

- **R7.1** A check is only coloured when its numbers are **complete**:
  - all three counts are filled in for "most plants" checks, and
  - at least 20 plants are counted for survival.

  Otherwise the check stays **blank**, not red.
- **R7.2** "Batch average" means the average of **every plot planted from the same seedling batch**.
- **R7.3** The **Zone summary** counts each zone's Green, Yellow and Red checks from each plot's **latest** QC record. It names the zones that have red checks.

```mermaid
flowchart TD
    A["A QC measurement is entered"] --> B{"Are the numbers complete?"}
    B -- "No" --> C["Leave blank"]
    B -- "Yes" --> D["Compare with the standard"]
    D --> E{"Meets the target?"}
    E -- "Yes" --> G["GREEN: on track"]
    E -- "No" --> F{"Close to the target?"}
    F -- "Yes" --> Y["YELLOW: watch it"]
    F -- "No" --> R["RED: take the corrective action"]
```

---

## 8. Data Check: comparing tables with each other

The Data Check compares tables with each other, with their own plan, and with today's date.

> **A warning is something to look at, not proof that something is wrong.** The Data Check never changes any data.

| # | The app warns when… |
|---|---|
| 1 | Work is recorded on a day **after today**, for example a harvest dated next month |
| 2 | A round has **no date, but a later round** of the same plot is done (skipped, or done but not written down) |
| 3 | A round is **past its planned date** and still not done |
| 4 | A record is dated **before the plot was planted** |
| 5 | A plot was **harvested but never planted** |
| 6 | A plot's first harvest came **less than 60 days after planting**, which is too soon for chili |
| 7 | A plot is in **Zone Records but not in QA/QC**, or the other way round |
| 8 | **Plants left** in Zone Records differs from QA/QC's **Total plant** |
| 9 | **Dead plants** differ from QA/QC's 7-day sample by **15 percentage points or more** |
| 10 | A day's **harvest kg** differs from QA/QC's by **more than 0.5 kg** |

- **R8.1** **If** a table or column a check needs is missing, **then** that check says why it can't run, instead of showing a false warning.

---

## 9. Notifications (the bell)

| Importance | When | Counted on the bell? |
|---|---|---|
| 🔴 **High** | A table **could not be read** from Google | Yes |
| 🟡 **Medium** | A new **app version** is ready or installed | Yes |
| 🟡 **Medium** | The **Data Check** found problems in a table | Yes |
| 🟡 **Medium** | Zones are **counted differently** in Zone Records and QA/QC | Yes |
| 🟡 **Medium** | A table has **not been read from Google for over a day** | Yes |
| ⚪ **Low** | New screens are ready (they appear at the next page change) | No |

- **R9.1** The list shows the **most important first**.
- **R9.2** Clicking a notification goes to the place that needs fixing: the Data Check, the farm or Settings.

### Missing data ("Needs you")

- **R9.3** A table with records shows which columns are **empty** and which are **partly filled**, and names the records that are missing values.
- **R9.4** Formula columns, automatic ID columns and Note columns are **not counted** as missing, because nobody types them.
- **R9.5** **If** more than half the records lack a column, **then** the column itself is named as "mostly missing" instead of listing every record.

---

## 10. What leaves the computer (privacy)

| Feature | What is sent | To where |
|---|---|---|
| Sign-in and Sync | The sign-in only. Sheets are **read**, never written | Google |
| Weather | The farm's **approximate place** (rounded to about 1 km), nothing else | Open-Meteo (free weather service) |
| AI chat (local assistant) | **Nothing.** It runs on this computer (Mac only), and the app works out counts and totals itself | — |
| AI dashboard suggestions | **Column information only, not the records.** Suggestions are checked before they are used | OpenRouter, or a local AI server the person sets up |
| Power BI file | All of this account's farms in one Excel file, saved **on this computer**. It can refresh a few seconds after each change | Local file |
| Backup | A copy of the whole database, **without Google sign-in** | Local file |
| Key / `.ukmac` file | Farm setup and Google links, **no records** | Whoever it is given to |

---

## 11. App updates (simple version)

```mermaid
flowchart LR
    A["Developer publishes"] --> B["Tests run"]
    B --> C{"All tests pass?"}
    C -- "No" --> D["Nothing is released"]
    C -- "Yes" --> E["Build for Mac and Windows"]
    E --> F["Release published"]
    F --> G["The app offers the update after it starts"]
```

- **R11.1** **On Mac:** the update installs by itself and is used **the next time the app opens**.
- **R11.2** **On Windows:** the person clicks to install, and the app restarts.
- **R11.3** **If** a release changes only the screens, **then** they load **without a restart**. **If** the new screens fail to start within a few seconds, **then** the app goes back to the old ones.
- **R11.4** Every update is checked against the developer's **signature** before it is installed.

---

## Questions to confirm with the farm team

1. **Young fruits per plant, and fruit length/diameter compared with the batch average:** the app marks these **Green when the plot is below the batch average**, and only Yellow/Red when it is **above** it (more than 10% or 20%). Their corrective actions ("Add Potassium & Calcium", "Spray Retention", "Investigate Stress") read as if *fewer or smaller* is the problem. Check which direction the farm means.
2. **The six day-to-day tables** (Soil Preparation, Irrigation, Fertigation, Pruning, Pesticides, Harvest) start with only *Date, Zone, Note* in the template. Their descriptions mention more, such as dose, product and weight. Should these columns be added to the template?

---

## Appendix: where each rule lives in the code (for developers)

| Section | File |
|---|---|
| Server version | `src/app/core/server-sync.ts`, `src/app/core/rights.ts`, `src/app/features/settings/server-account.ts`, `docs/SERVER.md` |
| 1. Access | `src-tauri/src/services/access.rs`, `src/app/core/layout/sign-in-gate.ts` |
| 2. Keys and files | `src-tauri/src/services/mac_key.rs`, `src-tauri/src/commands/mac_key.rs`, `src-tauri/src/services/mac_file.rs` |
| 3. Farms and template | `src-tauri/src/commands/macs.rs`, `src-tauri/src/services/template.rs` |
| 4. Import and sync | `src/app/features/import/import-dialog.ts`, `src/app/core/auto-sync.ts`, `src-tauri/src/services/google.rs` |
| 5–6. Stages and progress | `src/app/shared/sheet/stage-status.ts`, `src/app/shared/map/zone-layout.ts` |
| 7. Traffic lights | `src/app/features/qa-qc/analysis-checks.ts`, `src/app/features/qa-qc/zone-status.ts` |
| 8. Data Check | `src/app/features/data-check/qa-qc-checks.ts` |
| 9. Notifications | `src/app/features/notices/notices.ts`, `src/app/features/mac/mac-attention-model.ts` |
| 10. Privacy | `src/app/features/weather/weather-model.ts`, `src-tauri/src/services/assistant.rs`, `src-tauri/src/services/ai.rs` |
| 11. Updates | `RELEASING.md`, `src/app/core/updater.ts`, `src-tauri/src/services/ui_update.rs` |
