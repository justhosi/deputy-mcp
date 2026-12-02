# deputy-mcp

A TypeScript MCP (Model Context Protocol) server for [Deputy](https://www.deputy.com/) that lets an AI assistant view your shifts and open shifts, claim or bid on open shifts, confirm shifts, and handle swaps and offers — acting as your employee account via OAuth 2.0.

## Features

- **Read tools:** `deputy_whoami`, `deputy_list_my_shifts`, `deputy_next_shift`, `deputy_get_shift`, `deputy_list_open_shifts` (marks overlaps and `claim` vs `bid`), `deputy_list_my_bids`, `deputy_list_swap_options`, `deputy_get_swap_details`, `deputy_get_offer_status`.
- **Write tools:** `deputy_take_open_shift`, `deputy_withdraw_bid`, `deputy_confirm_shift`, `deputy_request_swap`, `deputy_respond_swap`, `deputy_cancel_swap`, `deputy_offer_shift`, `deputy_cancel_offer`.
- **Auth tools:** `deputy_auth_status`, `deputy_login`, `deputy_login_complete`, `deputy_logout`.
- **Transports:** `stdio` (default) and Streamable `http` (`/mcp`, Bearer-protected, `127.0.0.1` default).

---

## 1. OAuth Client Setup

Create your own OAuth client in Deputy — do **not** reuse or edit an OAuth client that belongs to another integration (for example an existing client registered by a third-party tool); leave those untouched.

Beginner step-by-step:

1. Log in to your Deputy account in the browser ([once.deputy.com](https://once.deputy.com)).
2. Open <https://once.deputy.com/my/oauth_clients>.
3. Click **New OAuth Client**.
4. Fill in the form:
   - **Name:** anything recognisable, e.g. `deputy-mcp (local OpenCode)`
   - **Description:** optional, e.g. `Personal MCP server for my shifts`
   - **Redirect Uri:** `http://localhost:8788/callback`
5. Click **Save**.
6. Copy the shown **Client Id** and **Client Secret** — you will need them for the configuration below (`.env`, `DEPUTY_CLIENT_ID` / `DEPUTY_CLIENT_SECRET`; see `.env.example`).

---

## 2. Configuration (Environment Variables)

| Variable | Default | Notes |
|---|---|---|
| `DEPUTY_CLIENT_ID` | — | **Required.** OAuth client ID |
| `DEPUTY_CLIENT_SECRET` | — | **Required.** OAuth client secret |
| `DEPUTY_REDIRECT_URI` | `http://localhost:8788/callback` | Must match your registered OAuth client |
| `DEPUTY_CALLBACK_HOST` | `127.0.0.1` (from redirect URI) | Callback listener bind host (`0.0.0.0` inside Docker) |
| `DEPUTY_TOKEN_PATH` | `~/.config/deputy-mcp/tokens.json` | Docker uses `/data/tokens.json` |
| `DEPUTY_TIMEZONE` | Location timezone from `/v1/my/setup` | Optional IANA timezone override |
| `DEPUTY_READ_ONLY` | `false` | Set `true` to hide all write tools |
| `DEPUTY_ENABLE_UNVERIFIED_WRITES` | `false` | Gates unverified POST payloads (`confirm=false` previews still work) |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` |
| `MCP_HTTP_HOST` | `127.0.0.1` | Bind host (`0.0.0.0` inside Docker) |
| `MCP_HTTP_PORT` | `3000` | HTTP port |
| `MCP_HTTP_API_KEY` | — | **Required** when `MCP_TRANSPORT=http` |

---

## 3. Running from Source

Requires Node.js >= 22.

```bash
npm install
npm run build
npm link    # installs the deputy-mcp CLI globally (adds deputy-mcp to PATH)
cp .env.example .env    # read by `docker compose`; the CLI itself does not load .env
# Fill in DEPUTY_CLIENT_ID and DEPUTY_CLIENT_SECRET in .env
```

After `npm link`, the CLI is available globally as `deputy-mcp`:

```bash
deputy-mcp status    # Shows login status, endpoint, and token expiry
deputy-mcp login     # Opens browser, listens on localhost:8788/callback
deputy-mcp logout    # Removes stored tokens
deputy-mcp serve     # Starts stdio MCP server
deputy-mcp serve --http  # Starts Streamable HTTP server on /mcp
```

Note: `login` and `serve` need `DEPUTY_CLIENT_ID`, `DEPUTY_CLIENT_SECRET`, and `DEPUTY_REDIRECT_URI` exported in your shell. The CLI reads the environment only — it does not load `.env` itself, so source it first (`set -a; . ./.env; set +a`) or export the values by hand. The easiest login path, if your MCP client is already connected, is the in-chat `deputy_login` tool — call it, open the returned URL in your browser, and the callback completes automatically.

---

## 4. MCP Client Configuration (OpenCode example)

### Option A: stdio (local)

```json
{
  "mcp": {
    "deputy": {
      "type": "local",
      "command": [
        "node",
        "/path/to/deputy-mcp/dist/cli.js",
        "serve"
      ],
      "environment": {
        "DEPUTY_CLIENT_ID": "your-client-id",
        "DEPUTY_CLIENT_SECRET": "your-client-secret",
        "DEPUTY_REDIRECT_URI": "http://localhost:8788/callback"
      },
      "enabled": true,
      "timeout": 60000
    }
  }
}
```

> Adjust the Node path and the `cli.js` path to your machine (`which node`, repo location). If the tools do not appear in your MCP client after editing the config, restart the client.

### Option B: Streamable HTTP (local or Docker)

```json
{
  "mcpServers": {
    "deputy": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer your-mcp-http-api-key"
      }
    }
  }
}
```

---

## 5. Docker Usage

### Start HTTP server

Set `MCP_HTTP_API_KEY` (plus `DEPUTY_CLIENT_ID` / `DEPUTY_CLIENT_SECRET`) in `.env`, then:

```bash
docker compose up -d
```

This exposes `127.0.0.1:3000/mcp` and persists tokens in the `deputy-data` volume (`/data/tokens.json`).

### Logging in with Docker (two ways)

1. **Local callback port:**
   ```bash
   docker compose run --rm -p 127.0.0.1:8788:8788 deputy-mcp login
   ```
2. **In-chat paste-back (for remote/headless setups):**
   Call `deputy_login`, open the returned URL in your browser, then paste the full redirected callback URL into `deputy_login_complete`.

### Running stdio mode in Docker

```bash
docker run -i --rm -e MCP_TRANSPORT=stdio -v deputy-data:/data --env-file .env deputy-mcp serve
```

---

## 6. Safety & Security

- **Two-step writes:** All write tools default to `confirm=false` (preview only). Only `confirm=true` sends a `POST` request, after re-checking shift state and reading back to verify.
- **Unverified write gate:** All write payload builders live in [`src/deputy/payloads.ts`](src/deputy/payloads.ts). Until payloads are verified via [`docs/api-notes.md`](docs/api-notes.md), `confirm=true` is blocked unless `DEPUTY_ENABLE_UNVERIFIED_WRITES=true`.
- **Overlap protection:** Overlapping shifts are blocked by default unless `allowOverlap=true`.
- **No POST retries:** Only `GET` requests retry on transient errors; `POST` requests never retry automatically.
- **Token security:** Tokens are stored atomically with `0600` permissions, refreshed behind a single-flight lock (handling Deputy's refresh-token rotation), and never logged or returned by tools.
- **HTTP security:** Refuses to start without `MCP_HTTP_API_KEY`, compares Bearer tokens in constant time (`SHA-256` + `timingSafeEqual`), validates `Origin` headers to prevent DNS rebinding, and runs as non-root `node` in Docker.

---

## 7. Development & Testing

```bash
npm test          # Run Vitest unit & integration suite
npm run typecheck # TypeScript strict check
npm run lint      # ESLint
npm run inspect   # Launch MCP Inspector against stdio server
```

---

## 8. Verified on this machine (2026-12-02)

- `npm run build`, `npm run typecheck`, and `npm test` (34 tests) all pass on Node 26 (mise-installed).
- Installed globally with `npm link` → `deputy-mcp` CLI on PATH; registered as a local MCP server in `~/.config/opencode/opencode.json`.
- Login succeeded via the in-chat `deputy_login` tool with the browser callback on `127.0.0.1:8788/callback`. Tokens are stored at `~/.config/deputy-mcp/tokens.json` (permissions `0600`) and expire after ~24h with automatic refresh.
- Read tools verified end-to-end: `deputy_auth_status`, `deputy_whoami`, `deputy_next_shift`, `deputy_list_open_shifts` (no upcoming or open shifts at that moment).
- Write tools remain gated by default: `confirm=false` previews work, `confirm=true` is blocked unless `DEPUTY_ENABLE_UNVERIFIED_WRITES=true`.

---

## 9. Troubleshooting

- **Callback port busy:** the local login flow binds port `8788` — make sure it is free before logging in.
- **Browser callback cannot reach the server:** use the paste-back flow instead — call `deputy_login`, open the returned URL in your browser, then paste the full redirected callback URL into `deputy_login_complete`.
- **Token expiry:** tokens are refreshed automatically (~24h lifetime); if login state is unclear, check `deputy-mcp status` or the `deputy_auth_status` tool.
- **Other OAuth clients:** do not edit or delete OAuth clients owned by other integrations; only your own `deputy-mcp` client.
- **Hide write tools:** set `DEPUTY_READ_ONLY=true` to hide all write tools from the MCP client.
