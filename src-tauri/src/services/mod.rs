//! What the app does beyond reading and writing tables: the UKMAC server (the server version's sign-in and API calls), Google sign-in and Drive, the optional AI
//! connection, `.ukmac` files, the chili template, which tab each table reads, whose MACs these are, UI-only updates, and UKMAC Dev (the copy beside UKMAC).

pub mod access;
pub mod ai;
pub mod assistant;
pub mod client_seal;
pub mod edition;
pub mod google;
pub mod links;
pub mod mac_file;
pub mod mac_key;
pub mod server;
pub mod template;
pub mod ui_update;
