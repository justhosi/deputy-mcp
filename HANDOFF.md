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
  Reviewed-by trailer present; tests, typecheck and lint all pass.

## Slice 2/2 — completed (history scrub + public push)
- All commits rewritten to author/committer `justhosi@users.noreply.github.com`
  (user chose this over pushing the personal email publicly).
- A second `git filter-branch` removed the literal local home path from all
  historical file trees and commit messages. Reviewer verified PASS: no client
  ID/secret, token, Deputy subdomain, personal email or local home path remains
  in any object; 34/34 tests still pass.
- Publisher created the PUBLIC repo `justhosi/deputy-mcp` and pushed `main`
  (11 commits, tip `626b017`). Live at https://github.com/justhosi/deputy-mcp.
- Repo-local `user.email` is now `justhosi@users.noreply.github.com` so future
  commits stay clean; global git config was not changed.

## What remains / next steps
1. Nothing is required for the install or publish — both are complete.
2. Optional: move the §8 "Verified on this machine" dev log out of the public
   README into local notes; keep credentials only in the local notes file and
   the OpenCode config (both outside the repo).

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
