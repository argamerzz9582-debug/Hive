# HIVE Server — local setup & API

The self-hosted HIVE server is the **single authority** for agent state, task
state, tool permissions, provider eligibility and workspace file operations.
The Android/React app connects to it over an authenticated HTTP API plus a
WebSocket event stream. Without a server, the app runs in **offline
simulation** mode (clearly labelled in the UI).

## Quick start

```bash
npm install                 # once — installs fastify, ws, zod, tsx
npm run server              # starts http://0.0.0.0:8787
```

On first run the server prints:

```
[hive] HIVE_TOKEN not set — generated an ephemeral token for this run:
  <token>
[hive] server v0.1.0 listening on http://0.0.0.0:8787
[hive] data: ./hive-data
[hive] shell tool: disabled (default)
```

Set `HIVE_TOKEN` to keep the same token across restarts. Paste the URL +
token into **Settings → SERVER → CONNECT** in the app (same LAN/VPN or
tunneled host; the app never hard-codes a remote server).

### Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | HTTP + WebSocket port |
| `HIVE_TOKEN` | ephemeral | Bearer token for `/api/*` and `?token=` on `/ws` |
| `HIVE_DATA_DIR` | `./hive-data` | SQLite DB + per-agent workspaces |
| `HIVE_APPROVED_HOSTS` | `""` | Extra provider hosts allowed for upstream calls |
| `HIVE_ALLOW_LOCAL_UPSTREAM` | off | Allow loopback provider endpoints (tests/dev) |
| `HIVE_ENABLE_SHELL` | off | **Opt-in** `exec` tool (arg-array, cwd/env allowlist, timeouts) |

## Security model

- **Bearer auth** on every `/api/*` route (timing-safe compare); WebSocket
  upgrades validate `?token=` the same way.
- **Strict Tier-A gate**: only providers in state `VERIFIED_TIER_A` are
  routable. There is **no** silent fallback to key/signup/paid/local models;
  an empty pool returns `NO_TIER_A_PROVIDER` with the message *"No verified
  Tier-A provider is currently available."*
- **SSRF defenses** (`server/src/providers/ssrf.ts`): scheme + host
  allowlist, DNS resolution pinned per attempt, private/loopback/link-local /
  metadata addresses blocked, redirects re-validated hop-by-hop.
- **Workspace files** (`server/src/workspace.ts`): traversal + symlink
  escape defense, 1 MB size cap, atomic writes, per-agent roots.
- **Terminal tool disabled by default**; enable with `HIVE_ENABLE_SHELL`
  only on trusted hosts.
- **Webhooks**: HMAC-SHA256 signature, ±5 min replay window, timing-safe
  compare, 100 KB body cap, 60 req/min rate limit, delivery-id idempotency.

## API surface (summary)

All routes below require `Authorization: Bearer <HIVE_TOKEN>` except
`POST /hooks/:token` (signed webhooks).

| Route | Purpose |
| --- | --- |
| `GET /api/status` | version, counts, verified Tier-A count, event cursor |
| `GET/POST /api/providers`, `/verify`, `/refresh`, `/discover`, `/evidence`, `/health` | Tier-A catalog, live verification (only activation path), health, evidence log |
| `GET/POST /api/router/policies`, `/preview`, `/status` | router policy (Strict Tier-A is global) |
| `POST /api/chat/completions` | **server-authoritative** chat; tampered model → `INELIGIBLE_MODEL` |
| `GET/POST/PATCH /api/agents[/:id]`, `/stop`, `/start`, `/run` | lifecycle + bounded runs |
| `GET/POST/PATCH /api/tasks[/:id]`, `/:id/approve` | FIPA-lite ledger with optimistic versions + approval gate |
| `GET/POST/DELETE /api/messages[...]` | FIPA mailbox (request/inform/propose/query/agree/refuse/done) |
| `GET/POST /api/memory[?q=]` | markdown-first memory with search |
| `GET/PUT /api/files`, `/files/content` | workspace file manager |
| `GET/POST /api/schedules` | durable scheduler (once/interval/daily, pause/resume) |
| `GET/POST /api/webhooks`, `/:id/events` | HMAC webhooks + delivery log |
| `POST /api/michael/goal` | supervisor planning (explicit `PLANNING_UNAVAILABLE` when no provider) |
| `GET /api/events?cursor=` | durable event log with cursor replay |
| `POST /hooks/:token` | public webhook ingest (signed) |

### WebSocket `ws://host:8787/ws?token=…&cursor=N`

Frames:

```jsonc
{ "type": "hello", "cursor": 42, "serverTime": "…" }            // first
{ "type": "event", "id": 43, "ts": "…", "eventType": "agent.step", "payload": { } }
```

`cursor` replays every event with `id > N` (up to 500) after `hello`, then
streams live events. Clients dedupe by `id` (monotonic) and re-fetch state
via `GET /api/events` or the REST list endpoints after reconnects.

## Data & durability

- SQLite (WAL) at `$HIVE_DATA_DIR/hive.sqlite` with versioned migrations
  (21 tables): agents, tasks, messages (mailbox), memory, leases, files
  journal, provider catalog + eligibility evidence + discovery candidates +
  health, routing events, schedules + runs, webhook endpoints + deliveries,
  settings, durable event log.
- **Restart recovery**: everything above survives a restart; the scheduler
  `tickOnce` is idempotent (no duplicate runs — covered by tests), leases are
  swept with expiry, and the event cursor continues from the DB.
- Each agent gets its own workspace directory under
  `$HIVE_DATA_DIR/workspace/<agentId>`.

## Tests

```bash
npm test                  # 52 unit/integration tests (all upstreams mocked)
node tools/e2e-server.mjs # 22-check E2E against a real server process
```

Both suites must be green before any release.
