# deputy-mcp — technical notes

A TypeScript MCP server exposing Deputy employee roster actions to an AI assistant.
This note records how it was installed and wired into this machine.

## Architecture
- `src/cli.ts` — CLI entrypoint: `serve` (stdio default / HTTP with `--http`), `login`, `logout`, `status`.
- `src/config.ts` — Zod validation of all env vars; requires `DEPUTY_CLIENT_ID` and
  `DEPUTY_CLIENT_SECRET`, and requires `MCP_HTTP_API_KEY` for HTTP transport.
- `src/auth/` — OAuth 2.0 authorization-code flow with localhost callback on
  `127.0.0.1:8788/callback`, single-flight token refresh, atomic token file (0600).
- `src/deputy/` — Deputy REST client and tool implementations.
- `src/transports/` — stdio and Streamable HTTP (`/mcp`) with Bearer check and Origin validation.
- `dist/` — compiled JS; `npm link` installs the `deputy-mcp` shim globally.

## Data flow
1. OpenCode spawns `node dist/cli.js serve` with `DEPUTY_CLIENT_ID`, `DEPUTY_CLIENT_SECRET`,
   and `DEPUTY_REDIRECT_URI` from `~/.config/opencode/opencode.json`.
2. Tools read/write tokens at `~/.config/deputy-mcp/tokens.json`; access tokens last ~24h
   and rotate refresh tokens on use.
3. Read tools call Deputy `GET /v1/my/*`; write tools default to `confirm=false` previews
   and only POST with `confirm=true` plus `DEPUTY_ENABLE_UNVERIFIED_WRITES=true` (payloads
   are not verified yet — see `docs/api-notes.md`).

## Decisions
- Chose **stdio** transport in OpenCode: no API key to manage, no listening socket, and
  the assistant starts/stops the server itself. HTTP transport remains available for
  Docker/remote use.
- Created a **separate OAuth client** named `deputy-mcp (local OpenCode)` instead of
  reusing the existing "StackOne Integration" client, whose redirect URI is owned by
  another integration.
- Stored credentials in `~/.config/opencode/opencode.json` (already `0600`, already holds
  other MCP secrets) rather than a separate file that OpenCode would not read.
- `npm link` added for direct CLI use; the OpenCode entry still uses an absolute node and
  script path so it does not depend on PATH resolution inside the MCP host.

## Verification (2026-12-02)
- `npm install`, `npm run build`, `npm run typecheck`, `npm test`: pass (34 tests).
- `deputy_auth_status`: logged in; the endpoint was the account's own Deputy install URL.
- `deputy_whoami`: returned the authenticated employee account (user, employee id, and
  email as Deputy reports them).
- `deputy_next_shift` and `deputy_list_open_shifts`: return empty lists (no shifts now).

## Trade-offs / limitations
- Payload builders for write tools are unverified; writes are gated off by default.
- Deputy's `defaultTimezone` from `/v1/my/setup` came back `UTC`; set `DEPUTY_TIMEZONE`
  if local time display matters.
- npm reported 7 dependency vulnerabilities (1 moderate, 3 high, 3 critical) from the
  existing lockfile; not changed as part of install.
