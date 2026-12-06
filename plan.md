# Plan: Cesium 3D Pilot — Tokyo → Shinagawa → Shin-Yokohama

> Goal: Evaluate whether a timetable-driven Shinkansen on real OSM track geometry over Google Photorealistic 3D Tiles (via CesiumJS + Cesium ion) looks good enough to build ShinASMR on.

## Scope & File Boundaries

New files only:
- `plan.md` (this plan)
- `pilot.html`
- `src/pilot/**`
- `scripts/pilot/**`
- `public/pilot/track.json`
- `tests/pilot/**`
- `CHANGELOG.md`

Allowed shared edits:
- `package.json`, `package-lock.json` (add `cesium` + static asset copy plugin)
- `vite.config.ts` (multi-page build input adding `pilot.html`, `cesium` chunk, Cesium static assets copy)
- `.gitignore` (ignore `output/qa-cesium-pilot/`)
- `README.md` (add `## Pilot` section)

Untouched: `index.html`, `src/*.ts` outside `src/pilot`, `public/assets-generated`, `.github/workflows/*`.

## Reuse Check (`CAPABILITIES.md`)
- Nothing reused from `CAPABILITIES.md` (portal CMS/SEO/esports modules do not apply to ShinASMR).
- Reused from this repo: Vitest, ESLint, strict TypeScript, Vite config & CI gates.
- Reused data: morning westbound departures and station coordinates from `~/dev/ShinASMR-mac/src/experience/timetable.ts` (verified against JR Central PDF 14.03.2026).

---

## Section-by-Section Design (Sections 1–9)

### 1. Track (`scripts/pilot/fetch-track.ts` → `public/pilot/track.json`)
- One-shot offline script querying Overpass API for Tokaido Shinkansen (`railway=rail`, 東海道新幹線 / JR Central) ways inside the Tokyo Station → Shin-Yokohama bounding box.
- Graph assembly: filter main-line running tracks (exclude sidings/service/depot spurs), order connected ways continuously from Tokyo Station (north end of Shinkansen platforms 14–19) westbound/southbound through Shinagawa to Shin-Yokohama.
- Pick a single continuous westbound/down track (or dual-track midline if cleaner — the exact choice will be recorded in `track.json` metadata and `README.md`).
- Compute cumulative geodetic chainage (`chainageM`, WGS84 / Haversine metres, strictly increasing).
- Project official station platform coordinates (Tokyo platforms 14–19, Shinagawa Shinkansen platforms, Shin-Yokohama Shinkansen platforms) onto the polyline to obtain exact `station.chainageM`.
- Trim polyline with a ~400 m tail buffer north of Tokyo departure nose (so all 16 cars sit on track at Tokyo) and ~150 m past Shin-Yokohama, keeping both `shinYokohama - tokyo` and total polyline length within ±3% of **25.5 km** (real track kilometres, not 28.8 km fare distance).
- Preserve per-span `tunnel` and `bridge` booleans from OSM tags, `osmWayIds`, `fetchedAt`, and licence `"© OpenStreetMap contributors, ODbL"`.

### 2. Timetable (`src/pilot/timetable.json`)
- Extract all 9 westbound morning trains departing Tokyo from `~/dev/ShinASMR-mac/src/experience/timetable.ts`:
  - `Nozomi 1`, `Nozomi 3`, `Hikari 631`, `Nozomi 5`, `Nozomi 7`, `Kodama 803`, `Nozomi 233`, `Hikari 701`, `Nozomi 9`.
- Keep stops for Tokyo, Shinagawa, and Shin-Yokohama only, with `source` URL (`https://global.jr-central.co.jp/en/info/timetable/_pdf/shinkansen_west_bound2603.pdf`) and `note`.
- Intermediate arrivals follow the Mac file rule: `arrival = departure - 1 min` with `"estimated": true` (Kodama 803 also matches 1 min before departure and notes its JR East detail source). No invented trains, no eastbound trains.

### 3. Motion (`src/pilot/motion.ts`)
- Pure TypeScript module (no DOM/Cesium dependencies).
- Exports `positionAt(trainId, jstSeconds, options?) → { chainage, speedMps, state: "before" | "dwell" | "moving" | "after", nextStop, ... }`.
- Trapezoidal velocity profile between consecutive stops:
  - Acceleration `a = 0.72 m/s²`, deceleration `d = 0.75 m/s²`.
  - Solve cruise velocity `v` from `K·v² - T·v + L = 0` (`K = 1/(2a) + 1/(2d)`) so arrival matches scheduled time.
  - Per-segment speed cap config (marked `// assumed, not official`):
    - Tokyo → Shinagawa: `110 km/h`
    - Shinagawa → Shin-Yokohama: `170 km/h`
  - If cap makes scheduled time impossible (`Δ < 0` or `v > v_max`), log warning via `console.warn` and stretch segment time at capped profile (never exceeding cap).
- Dwell at Tokyo starts 10 minutes before published departure (flagged illustrative, `speedMps = 0`).
- At every published departure (Tokyo, Shinagawa, Shin-Yokohama), transitions `dwell → moving` cleanly at `t = dep` within ±20 m and 2 s; after departing Shin-Yokohama past the pilot exit window, state becomes `"after"`.

### 4. 3D Scene & Debug Telemetry (`src/pilot/main.ts`, `src/pilot/scene.ts`, `src/pilot/telemetry.ts`)
- CesiumJS viewer mounted in `pilot.html`.
- `CESIUM_BASE_URL` configured via `src/pilot/cesium-env.ts` using `${import.meta.env.BASE_URL}cesium/` so it works identically at `/ShinASMR-codex/pilot.html` in dev and production build.
- With `VITE_CESIUM_ION_TOKEN`:
  - `globe: false` (Google Photorealistic 3D Tiles recommendation).
  - Create `Cesium.createGooglePhotorealistic3DTileset()` **once** per page load; never recreate or refresh it.
- Without token:
  - Plain WGS84 ellipsoid (`baseLayer: false` so zero Cesium ion network calls are made in CI/tests), track ribbon + 16-car train rendered normally, clear on-screen banner `нет токена Cesium ion`.
- Debug overlay (`?debug`):
  - Instruments fetch/resource requests to tile host (`tile.googleapis.com`) without ever logging keys/tokens; counts `rootLoads` (`root.json`) and `tileRequests`, plus live FPS, chainage, sampled height, and camera mode.
- Strict compliance: no tile data or sampled heights ever persisted to disk or repo.

### 5. Procedural Train & Height Sampling (`src/pilot/train.ts`, `src/pilot/heights.ts`)
- Procedural 16-car Shinkansen (25 m pitch, 3.36 m width, 3.6 m height), no logos or brand marks:
  - Clean white body, blue side stripe, dark tinted window band, light grey roof, dark underbody skirt.
  - Lead car (car 0) and rear car (car 15) have tapered aerodynamic long noses.
  - Built in-memory as minimal binary glTF (GLB) or Cesium primitives so each car updates via a single model matrix per frame and supports smooth alpha fading.
- Curve & grade alignment:
  - Car `n` (`0..15`) positioned at `headChainage - n * 25 m`, oriented from track tangent (front/rear bogie sampling) so the 16-car consist articulates cleanly around curves and viaduct grades.
- Height sampling (`heights.ts`):
  - In-memory profile sampled along track every ~25 m via `scene.sampleHeightMostDetailed(positions, trainObjects)`.
  - Initial pass after tileset loads + progressive local refinement around the active train as higher-LOD tiles stream in.
  - Outlier rejection (sliding median + grade clamping + gentle smoothing) to prevent jumps on overhead catenaries, pedestrian bridges, or viaduct pier gaps.
- Tunnel spans: when a car is inside an OSM `tunnel=true` span, smoothly fade its opacity to 0 and hide it.

### 6. Cameras (`src/pilot/camera.ts`)
- 3 camera modes via HUD buttons and keys `1` / `2` / `3` (plus `?cam=rear|side|free`):
  1. **Дрон сзади** (`1`): ≈150 m behind head, ≈70 m above track, exponentially smoothed position & target.
  2. **Сбоку** (`2`): ≈200 m to the train's right in local ENU frame, ≈50 m up, smooth tracking.
  3. **Свободная** (`3`): Cesium default `ScreenSpaceCameraController` with full mouse & mobile touch support.

### 7. Time & URL Params (`src/pilot/clock.ts`)
- JST clock (UTC+9).
- Mode **Сейчас**: if any pilot train is between `tokyoDep - 10 min` and `shinYokohamaDep`, follow it live at `1×`; otherwise show banner `Сейчас по выборке поездов нет — повтор утра` and replay morning from `05:55:00 JST` at `1×`.
- Speed controls: `1×`, `10×`, `60×`.
- URL params: `?t=HH:MM[:SS]`, `?train=<name>`, `?cam=rear|side|free`, `?debug`, `?speed=1|10|60`.

### 8. HUD & Attributions (`pilot.html`, `src/pilot/pilot.css`, `src/pilot/hud.ts`)
- Compact responsive overlay for both 1440×900 desktop and 390×844 mobile:
  - Train name (+ selector for pilot trains), next stop, `скорость (модель)`, JST clock, status/replay banner.
  - Camera switcher (`1`/`2`/`3`) and time/speed controls (`Сейчас`, `1×`/`10×`/`60×`).
  - Required note: `Расписание: JR Central PDF 14.03.2026, выборка; прибытия оценочные`.
  - Attributions: preserve Cesium's native credit display (Google logo + Cesium ion credit) and display `© OpenStreetMap contributors, ODbL` visibly on screen.

### 9. Token, Verification & QA
- Token read only from `VITE_CESIUM_ION_TOKEN` in gitignored `.env.local` (copied from `~/.config/shinasmr/cesium-ion.env` during local QA only; never printed, logged, or committed; `gitleaks protect --staged --redact` before every commit).
- Unit tests (`tests/pilot/track.test.ts`, `tests/pilot/motion.test.ts`):
  - Track length Tokyo → Shin-Yokohama within ±3% of 25.5 km; strictly increasing chainage; Tokyo < Shinagawa < Shin-Yokohama; initial westbound heading 150°–220°.
  - Motion: at every published departure, position within ±20 m and `dwell → moving` within 2 s; speed ≤ segment cap; speed 0 during dwell; arrival ≤ next departure; never moves backwards; cap-exceeded stretch behavior tested.
- Repo gates: `npm run typecheck`, `npm run lint`, `npm test`, `npm run check:prototype`, `timeout 15m npm run build`.
- Visual QA (with token on local preview, conserving root tile budget):
  - Desktop `1440×900` & Mobile `390×844` at `?t=06:00:30&train=Nozomi 1`, `?t=06:07`, and mid-segment (e.g. `?t=06:12&train=Nozomi 1`), each in «Дрон сзади» and «Сбоку» → `output/qa-cesium-pilot/`.
  - 5-minute session telemetry capture (root loads, tile requests, desktop/mobile FPS) for PR description & `selfcheck.md`.
