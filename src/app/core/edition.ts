/**
 * Which version of the app this is. `true` (branch `server_main`): the server version, which works with the UKMAC server
 * (docs/SERVER.md) instead of Google Sheets. What this version doesn't have is hidden behind this one flag rather than taken
 * out, so the Google version's code stays as it is on `main` and merges from there stay easy.
 */
export const SERVER_EDITION = true;
