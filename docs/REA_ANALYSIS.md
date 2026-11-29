# REA analysis — munder-difflin → Android rebuild

This rebuild was planned with **[REA](https://github.com/morluto/rea)** ("Reverse
Engineer Anything"), run against the desktop app source:

```bash
npx rea-agents@6.5.0 analyze-javascript-application ./munder-difflin --json
```

(The current REA release wants Node ≥ 22.23.4; 6.5.0 accepts our Node 22.22.3.)

## What REA found

| Metric | Value |
|---|---|
| Predicate | `rea.javascript-application-analysis` |
| Graph nodes | 4,973 |
| Graph edges | 5,509 |
| JavaScript modules | 77 |
| Electron renderer nodes | 248 |
| Electron main nodes | 1 |
| Endpoint nodes | 26 |
| Packages | 3 |
| Source files parsed | 1,940 |
| Root digest (sha256) | `ce5cdb0f…05e38e` |

Kinds in the graph: `javascript-asset` 960 · `artifact` 721 · `electron-renderer`
248 · `javascript-module` 77 · `endpoint` 26 · `electron-main` 1 · `package` 3.

## What it told us about the rebuild

1. **Two processes, one shell.** The graph shows a single `electron-main` node
   feeding 248 renderer nodes — the desktop app is a thin main process (pty,
   git hive, IPC) over a large renderer. *Android has no equivalent of that
   main process,* so everything the renderer owned (floor, board, roster) is
   kept, and everything the main process owned (node-pty, tmux, local git) is
   replaced by an on-device simulation + `localStorage` persistence. The
   **UI contract stays identical**; the runtime behind it changes.

2. **The renderer is the product.** 960 JS assets vs 1 main-process module:
   the value is in `src/renderer` — Pixi floor, xterm terminals, kanban,
   settings, procedural cast. This rebuild ports exactly those surfaces:
   - `scene/office/*` (portrait art, cast roster, costumes, pathfinding) —
     ported verbatim, so every face on Android is pixel-identical.
   - design tokens (`tokens.css` incl. dark theme), Press Start 2P / Inter /
     JetBrains Mono, `PixelPanel`/`PixelButton`/`Icon` — ported verbatim.
   - the Tiled office map + LimeZu tilesets — same files, new canvas renderer
     (no WebGL dependency; Canvas2D is safer across Android GPUs).

3. **Endpoints (26) are desktop-only** (Slack polling, update checks, webhooks,
   localtunnel). On Android these become the *concept* (triggers/asks live on
   the board) rather than live network services — the app is fully local-first.

4. **Where the desktop leaned on Electron APIs**, REA's renderer/main boundary
   made the cut lines obvious: terminal plane (`node-pty` + xterm), hive plane
   (git), config plane (JSON on disk). The Android rebuild maps them to
   simulated terminal streams, in-memory task ledger, and `localStorage`.

## Verbatim feature parity checklist

| Desktop feature | Android rebuild |
|---|---|
| Office floor (Pixi + Tiled map) | ✅ Canvas2D + same `office.tmj` + same tilesets |
| Procedural cast (15 characters) | ✅ same `portraitArt.ts` recipes |
| Agent roster strip | ✅ horizontal strip on Floor + Team list |
| Agent terminal + command bar | ✅ streaming terminal + composer |
| Command Center (tasks/ask/activity) | ✅ Board tab: kanban + Ask Me + Activity |
| Add/Edit agent (name/role/engine/model/face) | ✅ Hire bottom sheet |
| Settings: engines/keys/appearance/about | ✅ Settings tab (12 engines listed) |
| Shared memory | ✅ Memory tab with search |
| Onboarding / hive name | ✅ clock-in screen |
| Light/dark theme + season | ✅ same `data-cth-theme` / `data-cth-season` |
| Status language (idle/thinking/working/…) | ✅ same tokens, dots, badges |
| Toasts, ask-me badges | ✅ |
| Slack, webhooks, updates, MCP live config | ➖ out of scope for v0.1 (no desktop bridge on Android) |

Raw output: `rea-analysis.json` (129 MB, git-ignored) · summary:
`rea-summary.json`.
