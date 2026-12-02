# deputy-mcp

A TypeScript MCP (Model Context Protocol) server for [Deputy](https://www.deputy.com/) that lets an AI assistant view your shifts and open shifts, claim or bid on open shifts, confirm shifts, and handle swaps and offers — acting as your employee account via OAuth 2.0.

## Features

- **Read tools:** `deputy_whoami`, `deputy_list_my_shifts`, `deputy_next_shift`, `deputy_get_shift`, `deputy_list_open_shifts` (marks overlaps and `claim` vs `bid`), `deputy_list_my_bids`, `deputy_list_swap_options`, `deputy_get_swap_details`, `deputy_get_offer_status`.
- **Write tools:** `deputy_take_open_shift`, `deputy_withdraw_bid`, `deputy_confirm_shift`, `deputy_request_swap`, `deputy_respond_swap`, `deputy_cancel_swap`, `deputy_offer_shift`, `deputy_cancel_offer`.
- **Auth tools:** `deputy_auth_status`, `deputy_login`, `deputy_login_complete`, `deputy_logout`.
- **Transports:** `stdio` (default) and Streamable `http` (`/mcp`, Bearer-protected, `127.0.0.1` default).

---

## 1. OAuth Client Setup

1. Create a free developer account at [once.deputy.com](https://once.deputy.com).
2. Register a new OAuth 2.0 client with redirect URI:
   ```
   http://localhost:8788/callback
   ```
3. Copy your `client_id` and `client_secret` into `.env` (see `.env.example`).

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

```bash
npm install
npm run build
cp .env.example .env
# Fill in DEPUTY_CLIENT_ID and DEPUTY_CLIENT_SECRET in .env
```

### Login & CLI commands

```bash
node dist/cli.js login    # Opens browser, listens on localhost:8788/callback
node dist/cli.js status   # Shows login status, endpoint, and token expiry
node dist/cli.js logout   # Removes stored tokens
node dist/cli.js serve    # Starts stdio MCP server
node dist/cli.js serve --http  # Starts Streamable HTTP server on /mcp
```

---

## 4. Antigravity Configuration

### Option A: stdio (local)

```json
{
  "mcpServers": {
    "deputy": {
      "command": "node",
      "args": ["/path/to/home/dev/deputy-mcp/dist/cli.js", "serve"],
      "env": {
        "DEPUTY_CLIENT_ID": "your-client-id",
        "DEPUTY_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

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
