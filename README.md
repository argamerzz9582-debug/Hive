# Munder Difflin — Android

**The coolest app to use agents — rebuilt for Android.** Same concept, same
features, same assets as [HarnessMD/munder-difflin](https://github.com/HarnessMD/munder-difflin)
(the desktop office-of-agents app), re-laid-out for touch with a better mobile
UI.

<p>
  <img src="tools/shots/02-floor.png" alt="The office floor on a phone" width="260">
  <img src="tools/shots/04-board.png" alt="Command Center kanban" width="260">
  <img src="tools/shots/07-hire-sheet.png" alt="Hire agent sheet" width="260">
</p>

## What it is

You hire agents, give each a role, a face and an engine, and hand them work in
plain words. **Michael**, the orchestrator, runs the floor. You watch the office
you can watch — on a phone.

- **Same concept** — office floor with walking avatars, task board, Ask Me
  queue, shared memory, engines, procedural cast.
- **Free anonymous model routing** — a keyless `Free AI · anon` engine that
  fails over across free providers (Pollinations, AI Horde, Kilo, Kepler,
  Puter…): every agent keeps **its own model** (auto or a pinned provider) and
  the router **auto-shiftes on rate limits** — live provider health in
  Settings → FREE ROUTING.
- **Same assets** — the LimeZu office tilesets, `office.tmj` map, the exact
  procedural character portraits (`portraitArt.ts`), Press Start 2P / Inter /
  JetBrains Mono, the whole cream-and-ink token system incl. dark mode.
- **Better mobile UI** — bottom navigation, bottom-sheet modals, FAB hire
  button, thumb-sized targets, safe-area insets, drag/pinch floor camera,
  installable PWA.

### Screens

| | |
|---|---|
| **Floor** | The live office: agents walk to stations, status dots, thought bubbles, tap to select. |
| **Team** | Roster cards → agent detail with streaming terminal + command composer. |
| **Board** | Command Center: kanban (to do / doing / blocked / done), **Ask Me**, activity feed. |
| **Memory** | The hive's shared, searchable memory. |
| **Settings** | FREE ROUTING (auto-shift + live provider health), appearance, engines, credits. |

> **Note on the runtime:** the desktop app drives real CLI processes via
> `node-pty` + tmux. Android has no desktop process tree, so the office runs a
> faithful **simulation** (agents plan → use tools → report → occasionally stop
> for you) with on-device persistence — and agents hired on the
> **Free AI · anon** engine make **real, keyless LLM calls** through the
> failover router whenever the device is online. See
> [`docs/REA_ANALYSIS.md`](docs/REA_ANALYSIS.md) for how REA mapped the desktop
> architecture for this rebuild.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

Production build + preview:

```bash
npm run build
npm run preview    # http://localhost:4173
```

Open it on your phone via the network URL, then **Add to Home screen** — it
installs as a standalone PWA (manifest + service worker, offline shell).

## Package as a real Android app (Capacitor)

The web build is Capacitor-ready (`capacitor.config.ts`):

```bash
npm install
npm run build          # tsc + vite build → dist/
npx cap add android    # once — generates the android/ studio project
npx cap sync android   # copies dist/ into android/app/src/main/assets/public
cd android
./gradlew assembleDebug        # needs Android SDK + JDK 17
# APK → android/app/build/outputs/apk/debug/app-debug.apk
```

Or open it in Android Studio: `npx cap open android`.

> This sandbox has no JDK/Android SDK, so `android/` ships ready-to-build:
> run `assembleDebug` on any machine with the Android SDK.

## Project layout

```
src/
├── design/        # ported design system: tokens (light+dark), fonts, season
├── assets/        # SAME assets as desktop: tilesets, office.tmj, fonts, glyphs
├── scene/office/  # ported procedural cast: portraitArt, castRoster, costumes
├── floor/         # Canvas2D Tiled renderer + walking engine (new for mobile)
├── store/         # zustand store + office simulation + localStorage
├── ai/            # free anonymous router (failover, cooldowns) + engine glue
├── screens/       # Floor, Team, Agent detail, Board, Memory, Settings, Hire
├── components/    # PixelPanel/PixelButton/Icon (ported) + mobile shell parts
└── i18n/          # English copy in the Munder Difflin voice
tools/smoke.mjs    # headless smoke test (walks every screen, 0 console errors)
docs/REA_ANALYSIS.md   # REA reverse-engineering report that guided the port
```

## Credits & licenses

- **Concept & original app:** [Munder Difflin](https://github.com/HarnessMD/munder-difflin)
  (MIT) by Chaitanya Giri / HarnessMD. This is a faithful Android rebuild of it.
- **Tilesets:** Modern Interiors — RPG Tileset [16×16] by
  [LimeZu](https://limezu.itch.io/) under the Complete Version licence —
  **credits required, link must stay** (also in-app: Settings → Credits).
- **Map & floor engine lineage:** [shahar061/the-office](https://github.com/shahar061/the-office)
  (ISC) — `office.tmj`, tilesets, BFS pathfinding.
- **Cast:** original procedural artwork drawn by the app's own recipes — no
  third-party sprites.
- **Type:** Press Start 2P, Inter, JetBrains Mono (bundled, OFL).
- **Analysis:** [REA — Reverse Engineer Anything](https://github.com/morluto/rea)
  (MIT) used to map the desktop architecture (`docs/REA_ANALYSIS.md`).
