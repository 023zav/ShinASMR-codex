# Changelog

## Unreleased — Cesium 3D Pilot (`el/cesium-tokyo-pilot`)

- Added multi-page Vite entry `pilot.html` (`/ShinASMR-codex/pilot.html`) with `cesium` (`1.148.1`) and `vite-plugin-static-copy` copying Cesium `Assets`, `ThirdParty`, `Widgets`, and `Workers` to `dist/cesium/` (`CESIUM_BASE_URL` set for `/ShinASMR-codex/cesium/`).
- Added offline Overpass fetcher `scripts/pilot/fetch-track.ts` and committed `public/pilot/track.json`: westbound (down / 下り) Tokaido Shinkansen mainline track assembled from 101 directed OSM ways (485 points; Tokyo → Shin-Yokohama projected station distance 25,555.6 m; total length 26,148.33 m; initial Tokyo westbound heading 197.2°; tunnel and bridge span flags; licence `© OpenStreetMap contributors, ODbL`).
- Added `src/pilot/timetable.json` with all 9 westbound morning Tokyo departures from `ShinASMR-mac/src/experience/timetable.ts` (JR Central PDF 2026-03-14; intermediate arrivals estimated as departure − 1 min with `"estimated": true`, Kodama 803 supplemented by JR East detail timetable).
- Added pure modules `src/pilot/track.ts`, `src/pilot/motion.ts` (trapezoidal profile: 0.72 m/s² accel, 0.75 m/s² decel, assumed non-official segment caps 110 km/h Tokyo–Shinagawa and 170 km/h Shinagawa–Shin-Yokohama, log-and-stretch on cap overflow, 10-minute illustrative Tokyo pre-departure dwell), and `src/pilot/clock.ts` (JST live clock, morning 05:55 replay fallback, URL params `?t=`, `?train=`, `?cam=`, `?speed=`, `?debug`).
- Added 3D scene (`src/pilot/main.ts`, `src/pilot/train.ts`, `src/pilot/train-glb.ts`, `src/pilot/heights.ts`, `src/pilot/camera.ts`, `src/pilot/telemetry.ts`, `src/pilot/pilot.css`):
  - Single-creation Google Photorealistic 3D Tileset via Cesium ion (`globe: false`) with tokenless plain WGS84 ellipsoid fallback (`нет токена Cesium ion`).
  - Procedural 16-car Shinkansen GLB consist (25 m pitch, white body, blue stripe, tapered end noses, no logos/brand marks), articulated per car along curves and grades, fading out in OSM tunnel spans.
  - In-memory ~25 m elevation sampling via `scene.sampleHeightMostDetailed` with sliding lower-median filtering, grade clamping, and smoothing (no disk/repo persistence).
  - Three camera modes (`1` Дрон сзади, `2` Сбоку, `3` Свободная with touch support), responsive desktop/mobile HUD, Google/Cesium/OpenStreetMap attributions, and `?debug` tile/FPS telemetry overlay.
- Added unit tests `tests/pilot/track.test.ts` and `tests/pilot/motion.test.ts` (11 new tests; 75/75 total tests passing) and Playwright QA runner `scripts/pilot/qa-pilot.mjs`.
- Updated `README.md` with a `Pilot` section and `.gitignore` to ignore `output/qa-cesium-pilot/`.
