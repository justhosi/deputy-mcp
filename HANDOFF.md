# Handoff — deputy-mcp install (2026-12-02)

## Current state
- Repo installed locally, built, typechecked, tested (34/34 pass).
- `npm link` done: `deputy-mcp` CLI available globally.
- OAuth client created at once.deputy.com: name `deputy-mcp (local OpenCode)`,
  redirect URI `http://localhost:8788/callback`. Credentials live outside this repo (a
  private local notes file and the OpenCode config); nothing is committed here.
- OpenCode MCP server `deputy` registered in `~/.config/opencode/opencode.json`
  (stdio, absolute node + dist/cli.js paths). Config was picked up live.
- Logged in: tokens at `~/.config/deputy-mcp/tokens.json`, expiry 2026-12-03T10:36Z.
- Verified tools: `deputy_auth_status`, `deputy_whoami`, `deputy_next_shift`,
  `deputy_list_open_shifts` (last two returned empty lists).

## Slice 1/2 — completed (README + docs)
- `README.md` rewritten for installation: OAuth client setup at
  `https://once.deputy.com/my/oauth_clients`, `npm install` / `build` / `link`,
  CLI commands, OpenCode MCP config (placeholders only), verified section,
  troubleshooting.
- Reviewer corrected a factual error: the CLI has no dotenv loader; `.env` is only
  used by docker-compose. The README now tells users to source `.env` or export
  the three `DEPUTY_*` variables by hand.
- Personal identifiers (Deputy subdomain, email, user/employee IDs, local home
  paths) scrubbed from `TECHNICAL.md`, `HANDOFF.md` and README config example.
- Committed as `6c98ada` (`docs: document installation and login workflow`).
  Reviewed-by trailer present; tests, typecheck and lint all pass. Not pushed.

## What remains / next steps (Slice 2/2 — push)
1. USER DECIDED (2026-12-02): rewrite commit authorship to
   `justhosi@users.noreply.github.com` before pushing publicly. No remote exists
   yet, so the rewrite is safe. Keep author names unchanged.
2. No git remote is configured. `gh` is authenticated as GitHub user `justhosi`.
   Create a new PUBLIC repo with `gh repo create` and push `main` (publisher only,
   after the user's explicit permission — already given: "push it in a new public
   github repo").
3. Re-run the secret scan after the rewrite: client ID, client secret, token
   values, subdomain, personal email and local home paths must not appear in
   tracked files or commit metadata.

## Gotchas (continued)
- Restart OpenCode if the `deputy` tools do not appear in a fresh session.
- When shifts exist, try `deputy_list_my_shifts` / `deputy_list_swap_options`.
- Writes: read `docs/api-notes.md`, capture real payloads, then set
  `DEPUTY_ENABLE_UNVERIFIED_WRITES=true` only when verified.
- Tokens auto-refresh; if login breaks, use `deputy_login` / `deputy_login_complete`
  in chat (CLI login needs the three `DEPUTY_*` env vars).

## Gotchas
- Existing "StackOne Integration" OAuth client must not be edited/deleted.
- Callback port 8788 must be free for the localhost login flow.
- `DEPUTY_READ_ONLY=true` hides all write tools if a safer setup is wanted.
- CLI needs the three `DEPUTY_*` env vars set; OpenCode config supplies them for MCP use.
