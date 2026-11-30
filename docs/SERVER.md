# UKMAC Monitoring, server version (branch `server_main`)

`main` is the last Google Sheets version. On `server_main` the app works with **UKMAC_server**
(Rust + Postgres, `/api/v1`, see the server's README) instead of Google Sheets.

## How it works

- **Sign-in:** server address, email and password, in Settings. Accounts are made by an admin or a
  developer on the server; there is no sign-up and no Google sign-in.
- **A local copy:** the app keeps a copy of what the signed-in person may see in `server.db`, in the
  app's data folder. The Google-era `ukmac.db` is never opened or changed by this version.
  Every screen (tables, dashboards, Zone Map, Data Check, AI chat, Power BI, exports) reads the local
  copy, as before, so reading works offline.
- **Pull:** the copy is brought up to date from the server at start, after sign-in, every 2 minutes
  while the app is open, when the window gets focus, and with "Sync now". A pull replaces each farm's
  copy with the server's. Server ids are used as local ids, so they never clash and stay stable.
- **Changes go to the server first:** adding, editing, deleting and reordering rows, and every table
  or farm change, is sent to the server; only what the server accepted is written to the copy.
  Nothing is changed locally without the server, so there is nothing to merge. Without internet the
  app can be read but not changed.
- **Rights are the server's:** the server decides who may do what (admin; manager; farm staff;
  visitor; developer). The app hides what the person's role can't do, and shows the server's message
  when it refuses something.

## Contract between the Rust side and the screens

### New commands

| Command | Arguments | Returns |
|---|---|---|
| `server_status` | none | `ServerStatus` |
| `server_sign_in` | `url`, `email`, `password` | `ServerStatus` |
| `server_sign_out` | none | `ServerStatus` |
| `server_pull` | `macId` (number or null: every farm) | `PullReport` |

```ts
interface ServerAccount { userId: number; email: string; fullName: string; role: 'admin' | 'developer' | 'user' }
interface ServerStatus {
  url: string | null;          // the server address last used (kept after sign-out)
  signedIn: boolean;
  account: ServerAccount | null;
  lastPullAt: string | null;   // 'YYYY-MM-DD HH:MM:SS', UTC
  lastError: string | null;    // the last pull's problem, in plain words
}
interface PullReport { macs: number; sheets: number; rows: number; removed: number; at: string; problems: string[] }
```

- `server_sign_in` pulls every farm itself before it returns. A pull problem doesn't fail the sign-in; it
  shows in `lastError`. Signing in as another account (or another server) first clears the copy.
- The Rust side never pulls on its own. The screens call `server_pull` at start, every 2 minutes, on focus
  and for "Sync now". It fails only when nothing could be pulled (for example, no internet). A problem with
  one farm goes into `problems`, and the other farms are still brought up to date.
- `server_sign_out` ends the session on the server (if it can be reached), forgets the tokens and clears the
  copy. The settings and the server address stay.

### Changed data

- `Mac.myRole: string | null`: `'admin'` or `'developer'` (the account role, for people who see every
  farm), else the farm role `'manager' | 'farm_staff' | 'visitor'`.
- `Row.version: number` (the server's row version), `Row.createdBy: string | null`,
  `Row.updatedBy: string | null` (emails).
- Timestamps keep the app's format, `YYYY-MM-DD HH:MM:SS` (UTC).

### Existing commands

They keep their names, arguments and results. In the server version:

- **Reads from the local copy:** `list_macs`, `get_workbook` and `get_all_workbooks`.
  - Not signed in: `list_macs` and `get_all_workbooks` return `[]`.
  - Other reads fail with "Sign in to the server in Settings first."
  - The same goes for `list_imports`, `export_mac_file`, `export_mac_key`, `assistant_ask` and
    `backup_database`.
- **Changes:** go to the server, then write what it accepted into the copy:
  - `add_rows`, `update_cells`, `delete_rows`, `reorder_rows` and `undo_import`
  - `create_sheet`, `update_sheet`, `save_columns`, `save_dashboard`, `delete_sheet` and `reorder_sheets`
  - `create_mac`, `update_mac` and `delete_mac`
- **On failure:** the command fails with the server's message in plain words. A refused value names
  its row and column. When a row was changed by someone else meanwhile, the copy is updated to the
  server's version before the command fails, so the screen should load the table again rather than
  put back what it showed before.
- **`update_cells` and versions:** each `CellChange` may carry `version`, the row version the screen showed.
  The edit is sent with it (with the lowest, if one row's changes carry different versions), or with the copy's
  version when none is given. So a screen older than the copy gets a 409 instead of overwriting.
- **A row changed by someone else (409):** the message names the row by its place in the table ("Row 5 was
  changed by someone else meanwhile…").
- **A row gone from the server (404):** it is taken out of the copy and the command fails.
- **Not in this version, and refused with a message:**
  - Google: `google_save_client`, `google_sign_in`, `google_sign_out`, `google_list_spreadsheets`,
    `google_file_info` and `google_download`.
    - `google_status`, `google_cancel_sign_in` and `open_link` still answer.
    - `google.json` is shared with the Google version, so it is left untouched.
  - Links: `save_google_link`, `google_link_synced` and `delete_google_link`. `list_google_links` returns `[]`.
  - Claiming farms: `claim_macs`. `unowned_macs` returns `[]`.
  - `.ukmac` files and MAC keys: `peek_mac_file`, `import_mac_file`, `peek_mac_key` and `import_mac_key`.
    Peeking is refused too, because it is only the first step of an import.

## Roles in the app

| Role (`myRole`) | Rows | Tables, columns, farms |
|---|---|---|
| admin | add, edit, delete, reorder, import | everything |
| farm_staff | add, edit and delete their own rows, only in the tables assigned to them | no |
| manager | read only | no |
| visitor, developer | the farm shows without tables (the server gives them none) | no |

## Rust side: sign-in, errors and limits

- **Session:** kept in `server.json` beside `server.db`, owner-only, the way `google.json` is kept. It is never
  in the database, so a backup doesn't copy it.
  - The address must be `https://`. Plain `http://` is allowed only for `localhost`, `127.0.0.1` and `::1`.
  - Trailing slashes and a trailing `/api/v1` are taken off.
- **Tokens:** only one refresh runs at a time. The access token is refreshed when under 60 s are left, and once
  after a 401 (then the request is sent again, once).
  - If the server **refuses** the refresh, the person is signed out on this computer: "Your sign-in has
    ended. Sign in again in Settings." The copy stays until someone else signs in or the person signs out.
  - If the refresh **can't reach** the server, the session is kept, so the copy can still be read offline.
- **Errors in plain words:**
  - Refused values (422) are listed one per line, as `• Row 2, Harvest yield: "abc" is not a number.`.
  - Too many attempts (429): "Too many attempts. Try again in 15 minutes."
  - No connection: "Can't reach the server…".
  - Other errors use the server's own message.
- **Changes and the pull:** while a pull is fetching a farm, a change to that farm is written to the copy.
  The pull then leaves that farm for the next pull instead of putting back older data.
- **Limits of the server, handled here:**
  - The server takes 5,000 rows and 5 MB per request, so a bigger import is sent in parts. Each part becomes
    its own import, and "Undo import" takes out one part at a time.
  - When a table or column is renamed, the server doesn't update the formulas and links that name it. The
    app updates them as before and sends the other tables' columns too.
  - The server keeps the cells of a deleted column. They stay in the copy, unseen.
  - When a table is made with rows, the server gives the columns new keys (`c1`, `c2`…). The rows' cells are
    moved to the new keys before they are sent.
