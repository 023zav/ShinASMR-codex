# ASMR Shinkansen

A calm, timetable-driven Tokaido Shinkansen ambience simulator for the
browser. The world is an authored ladder of generated isometric art plates
(Japan → rail atlas → corridor → region → approach → city → station) with
live trains seated on hand-authored rail geometry, a quiet operations HUD,
and generative audio. English and Japanese UI.

Private prototype — not yet licensed for redistribution.

## Run

```bash
npm ci
npm run dev        # Vite dev server
npm run build      # production bundle in dist/
npm run preview    # serve the production bundle
```

## Quality gates

```bash
npm run typecheck  # strict TypeScript
npm run lint       # ESLint (flat config)
npm test           # Vitest: simulation + plate-ladder invariants
npm run check:prototype  # static asset/architecture checks
npm run qa:visual  # Playwright screenshot matrix -> qa/screenshots + qa/report.md
```

`qa:visual` captures desktop (1440x900) and mobile (390x844) across all 8
zoom bands and all five cities with a deterministic clock. Add
`-- --debug-routes` to overlay the authored rail polylines when tuning art
alignment. CI (GitHub Actions) runs all of the above on every push.

Useful URL parameters: `?zoom=6.5`, `?station=kyoto`, `?time=485`,
`?paused`, `?routedebug`.

## Architecture

| Path | Role |
| --- | --- |
| `src/plates.ts` | The art ladder: per-plate rail routes, line-progress coverage, station anchors, focus crops (pure data + math, unit-tested) |
| `src/render.ts` | PixiJS plate renderer: cover transform, crossfades, rail-aligned train consists, bounded texture cache |
| `src/sim.ts` | Pure timetable simulation (positions, dwell/move states) |
| `src/main.ts` | HUD wiring, localization, audio coupling |
| `src/i18n.ts` | EN/JA dictionaries and formatting |
| `docs/visual-pipeline.md` | How the plate ladder and visual QA work |

Asset regeneration (needs `OPENAI_API_KEY` with image generation access):

```bash
OPENAI_API_KEY=... npm run generate:assets -- --overwrite
```

## Pilot (CesiumJS + Google Photorealistic 3D Tiles)

An isolated 3D feasibility pilot lives at `/ShinASMR-codex/pilot.html` (`pilot.html` + `src/pilot/**`), running the real morning westbound Tokaido Shinkansen timetable on the **Tokyo → Shinagawa → Shin-Yokohama** segment over Google Photorealistic 3D Tiles via Cesium ion.

### Data & geometry
- **Track (`public/pilot/track.json`)**: generated offline once by `npx tsx scripts/pilot/fetch-track.ts` from OpenStreetMap via Overpass (`© OpenStreetMap contributors, ODbL`). Uses the **westbound (down / 下り) mainline track** assembled from 101 directed OSM ways (Tokyo → Shin-Yokohama projected station distance: 25,555.6 m; 26,148.3 m total including platform/exit runout), with per-span `tunnel` and `bridge` tags.
- **Timetable (`src/pilot/timetable.json`)**: 9 westbound morning departures from Tokyo (`Nozomi 1`, `Nozomi 3`, `Hikari 631`, `Nozomi 5`, `Nozomi 7`, `Kodama 803`, `Nozomi 233`, `Hikari 701`, `Nozomi 9`), verified against JR Central's 2026-03-14 westbound PDF. Intermediate arrivals are estimated as `departure - 1 min` (`"estimated": true`), matching `ShinASMR-mac/src/experience/timetable.ts`.
- **Motion (`src/pilot/motion.ts`)**: trapezoidal profile (`0.72 m/s²` accel, `0.75 m/s²` decel) with assumed (non-official) segment speed caps (`110 km/h` Tokyo–Shinagawa, `170 km/h` Shinagawa–Shin-Yokohama).
- **Heights & compliance**: 3D tile heights along the track are sampled in memory only via `scene.sampleHeightMostDetailed` (~25 m spacing, smoothed, never stored on disk or in the repo). Cars fade out inside OSM tunnel spans. The Google Photorealistic 3D Tileset is created once per page load and never recreated.

### Running locally with Cesium ion token
Create a gitignored `.env.local` in the repo root:

```bash
VITE_CESIUM_ION_TOKEN=<your-cesium-ion-token>
```

Without a token, `pilot.html` renders the OSM track and 16-car Shinkansen over a plain WGS84 ellipsoid with a `нет токена Cesium ion` banner (used by CI and offline tests).

Useful URL parameters:
- `?t=06:00:30` or `?t=06:07` — start at a specific JST time
- `?train=Nozomi%201` — select a specific train from the morning sample
- `?cam=rear|side|free` — initial camera mode (keys `1` / `2` / `3`)
- `?speed=1|10|60` — playback speed multiplier
- `?debug` — show live debug overlay (root loads, tile requests, FPS, chainage, sampled height)

### Pilot verification commands
```bash
npm test                                               # includes tests/pilot/{track,motion}.test.ts
node scripts/pilot/qa-pilot.mjs --mode=tokenless       # headless Chromium check without token
node scripts/pilot/qa-pilot.mjs --mode=visual          # 12 desktop/mobile screenshots (requires .env.local)
node scripts/pilot/qa-pilot.mjs --mode=session5m       # 5-minute session telemetry (requires .env.local)
```
