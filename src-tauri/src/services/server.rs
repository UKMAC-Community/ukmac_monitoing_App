//! The UKMAC server (branch `server_main`): the sign-in, and every call to the server's API (`/api/v1`).
//!
//! - **The session** (the server's address, the access token and when it runs out, the refresh token, and the
//!   account) is kept in `server.json` beside the database, owner-only, the way `google.json` is kept: never in the
//!   database, which a backup copies. Tokens and passwords are never logged.
//! - **Tokens:** the access token lasts minutes; it is made again from the refresh token when under a minute is left,
//!   or when the server answers 401 (then the request is sent once more). The server replaces the refresh token at
//!   each use and ends the whole session if a used one comes back, so only one refresh runs at a time, and the new
//!   pair is kept before it is used. When the server refuses the refresh, the person is signed out on this computer.
//!   A refresh that can't reach the server signs nobody out: the copy can still be read offline.
//! - **Errors** become plain sentences: the server's message, each refused value with its row and column, when to
//!   try again after too many attempts, and "can't reach the server" when it can't be reached.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::header::RETRY_AFTER;
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::error::{CmdResult, err};

/// This build is the server version. The Google-era commands it does not offer check this first and refuse; their
/// code stays as it is on `main`, so merges from `main` stay easy.
pub const SERVER_VERSION: bool = true;

pub const SIGN_IN_FIRST: &str = "Sign in to the server in Settings first.";
pub const SESSION_ENDED: &str = "Your sign-in has ended. Sign in again in Settings.";
pub const NO_GOOGLE: &str =
    "Google sign-in and Google Drive are not part of the server version: the data comes from the UKMAC server.";
pub const NO_GOOGLE_LINKS: &str =
    "Google Sheet links are not part of the server version: the tables are kept on the UKMAC server.";
pub const NO_CLAIMS: &str =
    "Claiming MACs is not part of the server version: the server decides who sees each MAC.";
pub const NO_MAC_FILES: &str =
    "Opening .ukmac files and MAC keys is not part of the server version: MACs come from the UKMAC server.";

/// The access token is made again when less than this is left (seconds).
const REFRESH_MARGIN: i64 = 60;
/// The most refused values listed in one message.
const MAX_ISSUES_SHOWN: usize = 12;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The signed-in account, as the server gives it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerAccount {
    pub user_id: i64,
    pub email: String,
    pub full_name: String,
    /// `admin`, `developer` or `user`.
    pub role: String,
}

/// What `server_status` gives the screens.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    /// The server address last used (kept after sign-out).
    pub url: Option<String>,
    pub signed_in: bool,
    pub account: Option<ServerAccount>,
    /// `YYYY-MM-DD HH:MM:SS`, UTC.
    pub last_pull_at: Option<String>,
    /// The last pull's problem, in plain words.
    pub last_error: Option<String>,
}

/// What is kept in `server.json`. No `Debug`: it holds the tokens.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    url: Option<String>,
    access_token: String,
    /// When the access token runs out (Unix seconds).
    expires_at: i64,
    refresh_token: String,
    /// When the sign-in itself ends (the server's RFC 3339 time; refreshing does not extend it).
    session_expires_at: Option<String>,
    account: Option<ServerAccount>,
    /// Whose data the local copy holds (`<url> <user id>`). None: not known, so the copy is cleared at the next sign-in.
    cache_owner: Option<String>,
    last_pull_at: Option<String>,
    last_error: Option<String>,
}

/// The server's answer to a sign-in or a refresh.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenPair {
    access_token: String,
    refresh_token: String,
    /// Seconds until the access token runs out.
    expires_in: i64,
    #[serde(default)]
    session_expires_at: Option<String>,
    pub user: ServerAccount,
}

/// A value the server refused, as it lists them (422).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    /// Which row of the request (0-based), when it carried several.
    #[serde(default)]
    pub row: Option<usize>,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub column: Option<String>,
    #[serde(default)]
    pub message: String,
}

/// Why a call to the server didn't give an answer to use.
#[derive(Debug)]
pub enum Failure {
    /// The server answered with an error.
    Refused {
        status: u16,
        /// The server's error code (`validation_failed`, `conflict`…), empty when the answer wasn't the server's JSON.
        code: String,
        message: String,
        /// 422: the refused values; 409: `{"row": …}`, the row as it is now.
        details: Option<Value>,
        /// 429: seconds to wait (the Retry-After header).
        retry_after: Option<u64>,
    },
    /// Nobody is signed in, or the sign-in has ended.
    SignedOut(&'static str),
    /// The server couldn't be reached, or its answer couldn't be read.
    Network(String),
}

impl Failure {
    pub fn status(&self) -> Option<u16> {
        match self {
            Failure::Refused { status, .. } => Some(*status),
            _ => None,
        }
    }

    /// 403 or 404: the server doesn't let this person see it (or it is gone).
    pub fn is_hidden(&self) -> bool {
        matches!(self.status(), Some(403 | 404))
    }

    pub fn details(&self) -> Option<&Value> {
        match self {
            Failure::Refused { details, .. } => details.as_ref(),
            _ => None,
        }
    }

    /// The failure in plain words. `row_name` names a row the server's list of refused values points at (its index
    /// in the request, or None for a request about one row).
    pub fn describe(&self, row_name: &dyn Fn(Option<usize>) -> Option<String>) -> String {
        match self {
            Failure::SignedOut(message) => message.to_string(),
            Failure::Network(message) => message.clone(),
            Failure::Refused { status, code, message, details, retry_after } => {
                explain(*status, code, message, details.as_ref(), *retry_after, row_name)
            }
        }
    }

    /// The failure in plain words, with refused values named by their row in the request ("Row 2").
    pub fn plain(&self) -> String {
        self.describe(&|row| row.map(|index| format!("Row {}", index + 1)))
    }
}

impl From<Failure> for String {
    fn from(failure: Failure) -> String {
        failure.plain()
    }
}

/// How long to wait, in words: "in 30 seconds", "in 15 minutes".
fn wait_words(seconds: u64) -> String {
    match seconds {
        0..=1 => "in a moment".into(),
        2..=89 => format!("in {seconds} seconds"),
        _ => {
            let minutes = seconds.div_ceil(60);
            if minutes < 90 {
                format!("in {minutes} minutes")
            } else {
                format!("in {} hours", minutes.div_ceil(60))
            }
        }
    }
}

/// An error answer in plain words.
fn explain(
    status: u16,
    code: &str,
    message: &str,
    details: Option<&Value>,
    retry_after: Option<u64>,
    row_name: &dyn Fn(Option<usize>) -> Option<String>,
) -> String {
    let said = message.trim();
    match status {
        422 if code == "validation_failed" => {
            let issues: Vec<Issue> = details
                .cloned()
                .and_then(|value| serde_json::from_value(value).ok())
                .unwrap_or_default();
            if issues.is_empty() {
                return "The server didn't accept some values.".into();
            }
            let mut lines = vec!["The server didn't accept some values:".to_string()];
            for issue in issues.iter().take(MAX_ISSUES_SHOWN) {
                let column = issue
                    .column
                    .clone()
                    .filter(|name| !name.trim().is_empty())
                    .unwrap_or_else(|| issue.key.clone());
                let place = match row_name(issue.row) {
                    Some(row) if column.is_empty() => row,
                    Some(row) => format!("{row}, {column}"),
                    None => column,
                };
                lines.push(format!("• {place}: {}", issue.message.trim()));
            }
            if issues.len() > MAX_ISSUES_SHOWN {
                lines.push(format!("…and {} more.", issues.len() - MAX_ISSUES_SHOWN));
            }
            lines.join("\n")
        }
        429 => match retry_after {
            Some(seconds) => format!("Too many attempts. Try again {}.", wait_words(seconds)),
            None => "Too many attempts. Wait a minute and try again.".into(),
        },
        300..=399 => "The server address answered with a redirect. Check the address in Settings (it starts with https://).".into(),
        500..=599 if code.is_empty() => format!("The server had a problem (HTTP {status}). Try again later."),
        500..=599 => format!("{} Try again later.", with_stop(said)),
        _ if !said.is_empty() && code.is_empty() => format!("The server refused the request (HTTP {status}): {said}"),
        _ if !said.is_empty() => said.to_string(),
        _ => format!("The server refused the request (HTTP {status})."),
    }
}

fn with_stop(text: &str) -> String {
    if text.is_empty() {
        "Something went wrong on the server.".into()
    } else if text.ends_with(['.', '!', '?']) {
        text.to_string()
    } else {
        format!("{text}.")
    }
}

/// An error answer read: the server's JSON (`{"error": {code, message, details}}`), or the start of whatever text came.
fn refused(status: u16, retry_after: Option<u64>, body: &str) -> Failure {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let error = parsed.as_ref().and_then(|value| value.get("error"));
    match error {
        Some(error) => Failure::Refused {
            status,
            code: error.get("code").and_then(Value::as_str).unwrap_or_default().to_string(),
            message: error.get("message").and_then(Value::as_str).unwrap_or_default().to_string(),
            details: error.get("details").cloned(),
            retry_after,
        },
        None => {
            let text: String = body.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect();
            Failure::Refused { status, code: String::new(), message: text, details: None, retry_after }
        }
    }
}

/// A request that got no answer, in plain words.
fn network(error: reqwest::Error) -> Failure {
    Failure::Network(if error.is_timeout() {
        "The server didn't answer in time. Check the internet connection and try again.".into()
    } else if error.is_connect() {
        "Can't reach the server. Check the internet connection and the server address in Settings.".into()
    } else if error.is_decode() || error.is_body() {
        "The server's answer could not be read. Try again.".into()
    } else {
        format!("Can't reach the server ({}).", error.without_url())
    })
}

/// The server's address as given in Settings, checked: `https://` (plain `http://` only for this computer:
/// localhost, 127.0.0.1, ::1), no user name, query or fragment, no trailing slash (and no `/api/v1`, which the app adds).
pub fn clean_url(text: &str) -> CmdResult<String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Enter the server's address, like https://ukmac.example.org".into());
    }
    let url = Url::parse(text).map_err(|_| "That isn't a web address. It looks like https://ukmac.example.org".to_string())?;
    // The parser writes hosts one way (lower case, `127.0.0.1`, `[::1]`), so these are compared exactly.
    let Some(host) = url.host_str().filter(|host| !host.is_empty()) else {
        return Err("That address has no server name in it.".into());
    };
    let local = matches!(host.to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        "http" => return Err("The server's address must start with https:// (plain http:// is only for a server on this computer).".into()),
        _ => return Err("The server's address must start with https://".into()),
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("Enter only the server's address, like https://ukmac.example.org".into());
    }
    let mut clean = url.as_str().trim_end_matches('/').to_string();
    for tail in ["/api/v1", "/api"] {
        if let Some(base) = clean.strip_suffix(tail) {
            clean = base.trim_end_matches('/').to_string();
        }
    }
    Ok(clean)
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(path, bytes)
}

/// The sign-in, its tokens, and the HTTP client; managed by Tauri, one for the app.
pub struct ServerState {
    file: PathBuf,
    stored: Mutex<Stored>,
    /// One token refresh at a time: the server ends the session if a refresh token is sent twice.
    refresh: tokio::sync::Mutex<()>,
    /// One pull at a time.
    pub(crate) pulling: tokio::sync::Mutex<()>,
    /// Goes up at every sign-in and sign-out (under the database's lock): work begun under an earlier sign-in never
    /// writes to the copy.
    epoch: AtomicU64,
    /// Per MAC, goes up whenever a change is written to its copy: a pull that fetched the MAC before that leaves it
    /// for the next pull rather than put back what it fetched.
    writes: Mutex<HashMap<i64, u64>>,
    http: reqwest::Client,
}

/// The sign-in a piece of work began under (see `ServerState::session`).
#[derive(Clone, Debug)]
pub struct Session {
    pub epoch: u64,
}

impl ServerState {
    pub fn load(folder: &Path) -> Self {
        let file = folder.join("server.json");
        let stored = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let mut http = reqwest::Client::builder()
            .user_agent(concat!("UKMAC-Monitoring/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            // A redirect is refused, not followed: it could carry the password or a token to another address.
            .redirect(reqwest::redirect::Policy::none());
        if cfg!(test) {
            // The tests talk to a server on this computer, whatever proxy it has.
            http = http.no_proxy();
        }
        ServerState {
            file,
            stored: Mutex::new(stored),
            refresh: tokio::sync::Mutex::new(()),
            pulling: tokio::sync::Mutex::new(()),
            epoch: AtomicU64::new(0),
            writes: Mutex::new(HashMap::new()),
            http: http.build().expect("an HTTP client"),
        }
    }

    fn stored(&self) -> Stored {
        self.stored.lock().map(|s| s.clone()).unwrap_or_default()
    }

    /// Changes what's kept: in memory first (so it is used at once), then on disk, owner-only, written whole and moved
    /// into place. The lock is held until the file is in place, so two changes at once (a token refresh and the end of
    /// a pull) are written one after the other, never an older one over a newer.
    fn update(&self, change: impl FnOnce(&mut Stored)) -> CmdResult<()> {
        let mut stored = self.stored.lock().map_err(err)?;
        change(&mut stored);
        let json = serde_json::to_vec_pretty(&*stored).map_err(err)?;
        let temp = self.file.with_extension("json.tmp");
        let _ = std::fs::remove_file(&temp);
        write_private(&temp, &json).map_err(err)?;
        std::fs::rename(&temp, &self.file).map_err(err)?;
        Ok(())
    }

    pub fn status(&self) -> ServerStatus {
        let s = self.stored();
        let signed_in = !s.refresh_token.is_empty();
        ServerStatus {
            url: s.url,
            signed_in,
            account: if signed_in { s.account } else { None },
            last_pull_at: s.last_pull_at,
            last_error: s.last_error,
        }
    }

    pub fn signed_in(&self) -> bool {
        !self.stored().refresh_token.is_empty()
    }

    /// The sign-in now, or "sign in first".
    pub fn session(&self) -> CmdResult<Session> {
        let s = self.stored();
        if s.refresh_token.is_empty() || s.account.is_none() {
            return Err(SIGN_IN_FIRST.into());
        }
        Ok(Session { epoch: self.epoch() })
    }

    pub fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    /// Whose data the copy holds (`<url> <user id>`).
    pub fn cache_owner(&self) -> Option<String> {
        self.stored().cache_owner
    }

    pub(crate) fn owner_key(url: &str, account: &ServerAccount) -> String {
        format!("{url} {}", account.user_id)
    }

    /// How many changes have been written to each MAC's copy (see `writes`).
    pub fn writes(&self) -> HashMap<i64, u64> {
        self.writes.lock().map(|w| w.clone()).unwrap_or_default()
    }

    /// A change was written to this MAC's copy. Called with the database locked.
    pub fn wrote(&self, mac_id: i64) {
        if let Ok(mut writes) = self.writes.lock() {
            *writes.entry(mac_id).or_insert(0) += 1;
        }
    }

    pub fn record_pull(&self, at: Option<String>, error: Option<String>) {
        let result = self.update(|s| {
            if at.is_some() {
                s.last_pull_at = at;
            }
            s.last_error = error;
        });
        if let Err(error) = result {
            eprintln!("The sync time could not be kept: {error}");
        }
    }

    /// Waits for any refresh under way, so a sign-in or sign-out never crosses one. Hold the guard while the session
    /// is replaced.
    pub async fn hold_refresh(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.refresh.lock().await
    }

    /// A new sign-in (call with `hold_refresh` held and the database locked). Returns true when the copy holds
    /// another account's data (or nobody knows whose), which must then be cleared.
    pub fn begin_session(&self, url: &str, pair: TokenPair) -> CmdResult<bool> {
        let owner = Self::owner_key(url, &pair.user);
        let changed = self.cache_owner().as_deref() != Some(owner.as_str());
        self.epoch.fetch_add(1, Ordering::SeqCst);
        self.update(|s| {
            s.url = Some(url.to_string());
            s.access_token = pair.access_token;
            s.expires_at = now() + pair.expires_in.max(0);
            s.refresh_token = pair.refresh_token;
            s.session_expires_at = pair.session_expires_at;
            s.account = Some(pair.user);
            s.cache_owner = Some(owner);
            if changed {
                s.last_pull_at = None;
                s.last_error = None;
            }
        })?;
        Ok(changed)
    }

    /// Signed out (call with `hold_refresh` held and the database locked, then clear the copy): the tokens and the
    /// account are forgotten; the server's address is kept.
    pub fn end_session(&self) -> CmdResult<()> {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        self.update(|s| {
            let url = s.url.take();
            *s = Stored { url, ..Stored::default() };
        })
    }

    /// The session ended on the server (it refused the refresh): the tokens go; the copy and whose it is stay, so
    /// signing in again as the same person keeps it.
    fn lose_tokens(&self) {
        let result = self.update(|s| {
            s.access_token.clear();
            s.refresh_token.clear();
            s.expires_at = 0;
            s.session_expires_at = None;
            s.account = None;
        });
        if let Err(error) = result {
            eprintln!("The ended sign-in could not be cleared from server.json: {error}");
        }
    }

    async fn send(
        &self,
        url: &str,
        method: Method,
        path: &str,
        body: Option<&Value>,
        token: Option<&str>,
    ) -> Result<reqwest::Response, Failure> {
        let mut request = self.http.request(method, format!("{url}/api/v1{path}"));
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(body);
        }
        request.send().await.map_err(network)
    }

    /// The answer's JSON (null for an empty answer), or the failure it says.
    async fn read(response: reqwest::Response) -> Result<Value, Failure> {
        let status = response.status();
        let retry_after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|text| text.trim().parse::<u64>().ok());
        let body = response.text().await.map_err(network)?;
        if status.is_success() {
            if body.trim().is_empty() {
                return Ok(Value::Null);
            }
            return serde_json::from_str(&body)
                .map_err(|_| Failure::Network("The server's answer could not be read. Check the server address in Settings.".into()));
        }
        Err(refused(status.as_u16(), retry_after, &body))
    }

    /// Signs in: the server checks the email and password and gives a token pair (nothing is kept here yet).
    pub async fn login(&self, url: &str, email: &str, password: &str) -> Result<TokenPair, Failure> {
        let body = json!({ "email": email, "password": password });
        let response = self.send(url, Method::POST, "/auth/login", Some(&body), None).await?;
        let value = Self::read(response).await?;
        serde_json::from_value(value)
            .map_err(|_| Failure::Network("The server's answer to the sign-in could not be read. Is this the UKMAC server's address?".into()))
    }

    /// The server's address and an access token with over a minute left (made again if not).
    async fn access(&self) -> Result<(String, String), Failure> {
        let s = self.stored();
        let Some(url) = s.url.clone().filter(|_| !s.refresh_token.is_empty()) else {
            return Err(Failure::SignedOut(SIGN_IN_FIRST));
        };
        if !s.access_token.is_empty() && s.expires_at > now() + REFRESH_MARGIN {
            return Ok((url, s.access_token));
        }
        self.refresh_after(&s.access_token).await
    }

    /// Makes a new token pair, unless another call already did since `stale` was read: then that one is used. One at a
    /// time; the new pair is kept before it is used. A refusal signs out here; no answer keeps the session.
    async fn refresh_after(&self, stale: &str) -> Result<(String, String), Failure> {
        let _turn = self.refresh.lock().await;
        let s = self.stored();
        let Some(url) = s.url.clone().filter(|_| !s.refresh_token.is_empty()) else {
            return Err(Failure::SignedOut(SESSION_ENDED));
        };
        if s.access_token != stale && !s.access_token.is_empty() && s.expires_at > now() + REFRESH_MARGIN {
            return Ok((url, s.access_token));
        }
        let body = json!({ "refreshToken": s.refresh_token });
        let response = self.send(&url, Method::POST, "/auth/refresh", Some(&body), None).await?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::BAD_REQUEST || status == StatusCode::FORBIDDEN {
            self.lose_tokens();
            return Err(Failure::SignedOut(SESSION_ENDED));
        }
        let value = Self::read(response).await?;
        let pair: TokenPair = serde_json::from_value(value)
            .map_err(|_| Failure::Network("The server's answer to the token refresh could not be read.".into()))?;
        let token = pair.access_token.clone();
        // The old refresh token no longer works: the new pair is kept before anything uses it.
        let kept = self.update(|next| {
            next.access_token = pair.access_token;
            next.refresh_token = pair.refresh_token;
            next.expires_at = now() + pair.expires_in.max(0);
            if pair.session_expires_at.is_some() {
                next.session_expires_at = pair.session_expires_at;
            }
            next.account = Some(pair.user);
        });
        if let Err(error) = kept {
            eprintln!("The new sign-in tokens could not be written to server.json: {error}");
        }
        Ok((url, token))
    }

    /// A signed-in request: the token made again first if it is about to run out, and once more after a 401.
    pub async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value, Failure> {
        let (mut url, mut token) = self.access().await?;
        let mut replayed = false;
        loop {
            let response = self.send(&url, method.clone(), path, body, Some(&token)).await?;
            if response.status() == StatusCode::UNAUTHORIZED && !replayed {
                replayed = true;
                (url, token) = self.refresh_after(&token).await?;
                continue;
            }
            return Self::read(response).await;
        }
    }

    pub async fn get(&self, path: &str) -> Result<Value, Failure> {
        self.call(Method::GET, path, None).await
    }

    pub async fn post(&self, path: &str, body: &Value) -> Result<Value, Failure> {
        self.call(Method::POST, path, Some(body)).await
    }

    pub async fn put(&self, path: &str, body: &Value) -> Result<Value, Failure> {
        self.call(Method::PUT, path, Some(body)).await
    }

    pub async fn patch(&self, path: &str, body: &Value) -> Result<Value, Failure> {
        self.call(Method::PATCH, path, Some(body)).await
    }

    pub async fn delete(&self, path: &str) -> Result<Value, Failure> {
        self.call(Method::DELETE, path, None).await
    }

    /// Ends this session on the server too, if it can be reached; nothing is said if not.
    pub async fn logout_quietly(&self) {
        if self.signed_in() {
            let _ = self.call(Method::POST, "/auth/logout", None).await;
        }
    }

    /// Makes the access token look spent, so the next call refreshes it (for the end-to-end test).
    #[cfg(test)]
    pub(crate) fn spend_access_token(&self) {
        let _ = self.update(|s| s.expires_at = 0);
    }

    /// The refresh token now (for the end-to-end test, which checks it was replaced).
    #[cfg(test)]
    pub(crate) fn refresh_token_for_tests(&self) -> String {
        self.stored().refresh_token
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn by_index(row: Option<usize>) -> Option<String> {
        row.map(|index| format!("Row {}", index + 1))
    }

    #[test]
    fn the_address_must_be_https_except_on_this_computer() {
        assert_eq!(clean_url(" https://ukmac.example.org/ ").unwrap(), "https://ukmac.example.org");
        assert_eq!(clean_url("https://UKMAC.example.org//").unwrap(), "https://ukmac.example.org");
        assert_eq!(clean_url("https://example.org/ukmac/").unwrap(), "https://example.org/ukmac");
        assert_eq!(clean_url("https://example.org/api/v1/").unwrap(), "https://example.org");
        assert_eq!(clean_url("https://example.org:8443").unwrap(), "https://example.org:8443");
        assert_eq!(clean_url("http://127.0.0.1:18082/").unwrap(), "http://127.0.0.1:18082");
        assert_eq!(clean_url("http://localhost:8080").unwrap(), "http://localhost:8080");
        assert_eq!(clean_url("http://[::1]:8080/").unwrap(), "http://[::1]:8080");
        for refused in [
            "http://ukmac.example.org",
            "http://192.168.1.10:8080",
            "http://127.0.0.2",
            "http://localhost.example.org",
            "ftp://example.org",
            "example.org",
            "",
            "https://someone:word@example.org",
            "https://example.org/?next=1",
            "https://example.org/#top",
        ] {
            assert!(clean_url(refused).is_err(), "{refused} should be refused");
        }
    }

    #[test]
    fn refused_values_are_listed_with_their_row_and_column() {
        let body = r#"{"error":{"code":"validation_failed","message":"Some values were not accepted.","details":[
            {"row":0,"key":"c5","column":"Harvest yield","message":"\"abc\" is not a number."},
            {"row":2,"key":"c4","column":"Date harvest","message":"This column is required."},
            {"row":1,"key":"c9","message":"Not a column of this table."}]}}"#;
        let text = refused(422, None, body).describe(&by_index);
        assert_eq!(
            text,
            "The server didn't accept some values:\n• Row 1, Harvest yield: \"abc\" is not a number.\n• Row 3, Date harvest: This column is required.\n• Row 2, c9: Not a column of this table."
        );
        // One row's edit: the caller names the row.
        let body = r#"{"error":{"code":"validation_failed","message":"x","details":[{"key":"c5","column":"Harvest yield","message":"\"abc\" is not a number."}]}}"#;
        let text = refused(422, None, body).describe(&|row| Some(row.map_or("Row 7".into(), |i| format!("Row {i}"))));
        assert!(text.ends_with("• Row 7, Harvest yield: \"abc\" is not a number."), "{text}");
    }

    #[test]
    fn a_long_list_of_refusals_is_cut_short() {
        let details: Vec<Value> = (0..20)
            .map(|i| json!({"row": i, "key": "c1", "column": "Plot", "message": "This column is required."}))
            .collect();
        let body = json!({"error": {"code": "validation_failed", "message": "", "details": details}}).to_string();
        let text = refused(422, None, &body).plain();
        assert_eq!(text.lines().count(), 1 + MAX_ISSUES_SHOWN + 1);
        assert!(text.ends_with("…and 8 more."));
    }

    #[test]
    fn errors_become_plain_words() {
        let json = |status: u16, code: &str, message: &str| {
            refused(status, None, &json!({"error": {"code": code, "message": message}}).to_string()).plain()
        };
        assert_eq!(json(401, "unauthorized", "Wrong email or password."), "Wrong email or password.");
        assert_eq!(
            json(403, "forbidden", "Only an admin can change a MAC's set-up."),
            "Only an admin can change a MAC's set-up."
        );
        assert_eq!(json(404, "not_found", "MAC not found."), "MAC not found.");
        assert_eq!(
            json(409, "conflict", "A MAC with that code already exists."),
            "A MAC with that code already exists."
        );
        assert_eq!(
            json(500, "internal", "Something went wrong on the server."),
            "Something went wrong on the server. Try again later."
        );
        // Not the server's JSON: a proxy's page, or axum refusing a body it couldn't read.
        assert_eq!(refused(502, None, "<html>Bad gateway</html>").plain(), "The server had a problem (HTTP 502). Try again later.");
        assert_eq!(
            refused(422, None, "Failed to deserialize the JSON body: startDate: input contains invalid characters").plain(),
            "The server refused the request (HTTP 422): Failed to deserialize the JSON body: startDate: input contains invalid characters"
        );
        assert!(refused(308, None, "").plain().contains("redirect"));
        assert_eq!(refused(418, None, "").plain(), "The server refused the request (HTTP 418).");
        assert_eq!(Failure::SignedOut(SESSION_ENDED).plain(), SESSION_ENDED);
    }

    #[test]
    fn too_many_attempts_says_when_to_try_again() {
        let body = r#"{"error":{"code":"too_many_requests","message":"Too many attempts. Wait and try again."}}"#;
        assert_eq!(refused(429, Some(42), body).plain(), "Too many attempts. Try again in 42 seconds.");
        assert_eq!(refused(429, Some(900), body).plain(), "Too many attempts. Try again in 15 minutes.");
        assert_eq!(refused(429, Some(1), body).plain(), "Too many attempts. Try again in a moment.");
        assert_eq!(refused(429, Some(7200), body).plain(), "Too many attempts. Try again in 2 hours.");
        assert_eq!(refused(429, None, body).plain(), "Too many attempts. Wait a minute and try again.");
    }

    #[test]
    fn a_conflict_keeps_the_row_as_it_is_now() {
        let body = r#"{"error":{"code":"conflict","message":"Someone else changed this row since you opened it. Here it is as it is now.","details":{"row":{"rowId":5,"version":3}}}}"#;
        let failure = refused(409, None, body);
        assert_eq!(failure.status(), Some(409));
        assert_eq!(failure.details().and_then(|d| d.pointer("/row/version")), Some(&json!(3)));
        assert!(!failure.is_hidden());
        assert!(refused(404, None, "{}").is_hidden() && refused(403, None, "").is_hidden());
    }

    #[test]
    fn the_session_is_kept_owner_only_and_sign_out_keeps_the_address() {
        let dir = std::env::temp_dir().join(format!("ukmac-server-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = ServerState::load(&dir);
        assert!(!state.status().signed_in);
        assert_eq!(state.session().unwrap_err(), SIGN_IN_FIRST);
        let pair: TokenPair = serde_json::from_value(json!({
            "accessToken": "a1", "refreshToken": "r1", "tokenType": "Bearer", "expiresIn": 900,
            "sessionExpiresAt": "2026-12-07T10:00:00Z",
            "user": {"userId": 3, "email": "admin@example.test", "fullName": "Admin", "role": "admin",
                     "isActive": true, "lastLoginAt": null, "createdAt": "2026-11-29T10:00:00Z"}
        }))
        .unwrap();
        let epoch = state.epoch();
        assert!(state.begin_session("https://ukmac.example.org", pair).unwrap(), "nobody's copy yet: cleared");
        assert!(state.epoch() > epoch);
        let status = state.status();
        assert!(status.signed_in);
        assert_eq!(status.account.as_ref().map(|a| a.user_id), Some(3));
        assert_eq!(state.cache_owner().as_deref(), Some("https://ukmac.example.org 3"));
        // Read back as the next start would.
        let again = ServerState::load(&dir);
        assert!(again.status().signed_in);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("server.json")).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "server.json must be owner-only, was {mode:o}");
        }
        state.end_session().unwrap();
        let status = state.status();
        assert!(!status.signed_in && status.account.is_none());
        assert_eq!(status.url.as_deref(), Some("https://ukmac.example.org"));
        assert_eq!(state.cache_owner(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
