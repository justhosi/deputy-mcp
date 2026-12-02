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

## What remains / next steps
1. Restart OpenCode if the `deputy` tools do not appear in a fresh session (config was
   picked up live this time, but a restart guarantees a clean load).
2. When shifts exist, try `deputy_list_my_shifts` / `deputy_list_swap_options`.
3. Writes: read `docs/api-notes.md`, capture real payloads, then set
   `DEPUTY_ENABLE_UNVERIFIED_WRITES=true` only when verified.
4. Tokens auto-refresh; if login breaks, run `deputy-mcp logout` then `deputy-mcp login`
   (or use `deputy_login` / `deputy_login_complete` in chat).

## Gotchas
- Existing "StackOne Integration" OAuth client must not be edited/deleted.
- Callback port 8788 must be free for the localhost login flow.
- `DEPUTY_READ_ONLY=true` hides all write tools if a safer setup is wanted.
- CLI needs the three `DEPUTY_*` env vars set; OpenCode config supplies them for MCP use.
