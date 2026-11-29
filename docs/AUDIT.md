# HIVE — Phase 0 audit & current-state classification

Audit of the repository before the hybrid-backend implementation
(master prompt PART 1). Classification legend:

- **REAL** — backed by functioning implementation
- **PARTIAL** — some real behavior, important paths missing
- **MOCKED** — fake/simulated behavior
- **PLACEHOLDER** — UI/config exists, no implementation
- **BROKEN** — exists but fails
- **NOT IMPLEMENTED** — absent

## Architecture map (before)

```
Android (Capacitor WebView) ─┐
                             ├─► React + TypeScript + Vite (src/)
Browser PWA ─────────────────┘      ├─ zustand store (localStorage, sync)
                                    ├─ Canvas2D office simulation (store/simulation.ts)
                                    ├─ client-side free router (src/ai/router.ts)
                                    └─ NO backend, NO database, NO realtime
```

## Feature classification (before this change)

| Area | Files | Status | Issue / impact | Fix |
|---|---|---|---|---|
| Frontend framework / entry | `src/main.tsx`, `src/App.tsx` | REAL | works | preserve |
| Backend runtime & API | — | NOT IMPLEMENTED | no server; app is offline-only | add `server/` Fastify + WS |
| Database / persistence | `src/store/store.ts` (localStorage) | PARTIAL | lost on cleared storage; no cross-device state | SQLite (`node:sqlite`) on server; localStorage kept for offline mode |
| State management | zustand | REAL | — | keep as UI state; server = authority when connected |
| Provider/model config & request path | `src/ai/router.ts` | PARTIAL | real anonymous calls, but client-authoritative, no eligibility evidence, Puter browser-only, no server gate | move authority to server: Tier-A catalog + evidence + strict gate; client router kept for **offline mode only** |
| Agent lifecycle | `store/simulation.ts` | MOCKED | avatars driven by `setTimeout`/random events; no real sessions | server agent runtime with persisted lifecycle + bounded loop |
| Terminal/process execution | — | NOT IMPLEMENTED | desktop upstream used `node-pty`; mobile cannot | server-side tool runner; shell tool **disabled by default** (env + approval) |
| Filesystem & Git | — | NOT IMPLEMENTED | — | workspace root + path-safe tools + leases + `git` read ops/commit w/ approval |
| MCP | — | NOT IMPLEMENTED | — | reported partial (see final report); no unsafe stub |
| Skills | — | NOT IMPLEMENTED | — | minimal: metadata discovery (`SKILL.md`), enable/disable, no auto-execution |
| Scheduler & background jobs | — | NOT IMPLEMENTED | — | durable `schedules` table + ticker, restart-safe |
| Auth | — | NOT IMPLEMENTED | — | bearer `HIVE_TOKEN` on all `/api/*` (health excluded) |
| WebSocket / realtime | — | NOT IMPLEMENTED | — | `/ws` event stream with cursor replay |
| Android/Capacitor | `android/`, `capacitor.config.ts` | REAL | preserved; signs release | keep; UI gains server connection |
| Build/test/lint | `npm run build`, `tools/smoke.mjs` | PARTIAL | no unit tests, no server tests | add `node --test` suite + `npm test` in CI |
| Fake agent activity | `store/simulation.ts` | MOCKED | synthetic thoughts/tasks | kept **only** as explicit offline sim mode (labelled); connected mode shows real events only |
| Fake token counts | `AgentDetailScreen` (`TOKENS`) | MOCKED | fabricated usage | show real `usage` when server provides it, otherwise `—` |
| API-key fields | — | n/a | none present (verified: no key inputs in UI) | none added for Tier-A (by rule) |
| Static engine arrays | `store/store.ts` `ENGINES` | PLACEHOLDER | "ready" flags are decorative | server `/api/providers` is source of truth when connected |
| Dead/do-nothing actions | — | REAL | smoke test covers all buttons | keep + extend smoke |
| Loading/error/empty states | screens | PARTIAL | no server states yet | add connecting/offline/error states |

## Implementation plan (file-level)

1. **Server foundation** — `server/src/{config,db,auth,events,app,index}.ts`, `server/tsconfig.json`.
2. **Tier-A engine** — `server/src/providers/{types,catalog,eligibility,adapters,ssrf,router,verify,discovery}.ts` + tests.
3. **Agent system** — `server/src/{tasks,agents,mailbox,memory,leases,workspace,runtime,michael}.ts` + `server/src/tools/*` + tests.
4. **Jobs** — `server/src/{scheduler,webhooks}.ts` + tests.
5. **HTTP/WS API** — `server/src/routes/*`.
6. **Frontend** — `src/api/{types,client,realtime,sync}.ts`, store connection slice, Settings server section, Free AI Hub, agent detail diagnostics.
7. **Docs** — `docs/SERVER.md`, `docs/IMPLEMENTATION_REPORT.md`; README update; CI `npm test` gate.

Risks: `node:sqlite` is experimental (warning only, works on Node 22);
live provider verification cannot run from this sandbox (network-blocked) —
providers therefore start as `NEEDS_REVIEW` and become `VERIFIED_TIER_A`
only via an operator-triggered live probe (`POST /api/providers/verify`).
