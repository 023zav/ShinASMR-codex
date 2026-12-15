// MUST be imported first so globalThis.CESIUM_BASE_URL is set before Cesium initializes.
import "./cesium-env";
import "cesium/Build/Cesium/Widgets/widgets.css";
import "./pilot.css";

import * as Cesium from "cesium";
import { PilotCameraController } from "./camera";
import {
  REPLAY_END_JST_SECONDS,
  REPLAY_START_JST_SECONDS,
  findActiveTrainsAt,
  getCurrentJstSeconds,
  pickTrainForTime,
  resolveInitialPilotParams,
  type CameraMode,
  type SpeedMultiplier
} from "./clock";
import { TrackHeightProfile } from "./heights";
import {
  PILOT_TIMETABLE,
  findTrain,
  formatJstSeconds,
  parseJstTimeToSeconds,
  positionAt,
  setMotionTrack,
  type MotionPosition
} from "./motion";
import { PilotTelemetry, type PilotTelemetrySnapshot } from "./telemetry";
import { sampleTrackAt, type PilotTrackJson } from "./track";
import { PilotTrain } from "./train";

type PilotQaHandle = {
  setTime: (timeStr: string) => void;
  setTrain: (trainNameOrId: string) => void;
  setCamera: (mode: CameraMode) => void;
  setSpeed: (speed: SpeedMultiplier) => void;
  setPaused: (paused: boolean) => void;
  setDebug: (enabled: boolean) => void;
  getTelemetry: () => PilotTelemetrySnapshot;
  getState: () => {
    hasToken: boolean;
    tilesetReady: boolean;
    tilesLoaded: boolean;
    trainReady: boolean;
    trainName: string;
    jstTime: string;
    camera: CameraMode;
    speed: SpeedMultiplier;
    chainageM: number;
    speedKmh: number;
    motionState: string;
    heightM: number;
    sampledHeights: number;
  };
  resampleNow: () => Promise<void>;
};

declare global {
  interface Window {
    __pilot?: PilotQaHandle;
  }
}

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

function formatNextStopLabel(pos: MotionPosition): string {
  if (pos.state === "before") {
    return "Ожидание отправления из Tokyo";
  }
  if (pos.state === "dwell") {
    if (pos.dwellIllustrative) {
      return `Стоянка в Tokyo (иллюстративно) → ${pos.nextStop}`;
    }
    if (pos.currentStation === "Shin-Yokohama") {
      return "Стоянка в Shin-Yokohama";
    }
    return `Стоянка в ${pos.currentStation ?? ""} → ${pos.nextStop}`;
  }
  if (pos.state === "after") {
    return "Поезд прошёл Shin-Yokohama";
  }
  return pos.nextStop;
}

async function loadTrackJson(): Promise<PilotTrackJson> {
  const base = import.meta.env.BASE_URL.endsWith("/")
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const resp = await fetch(`${base}pilot/track.json`);
  if (!resp.ok) {
    throw new Error(`Failed to load track.json (HTTP ${resp.status})`);
  }
  return (await resp.json()) as PilotTrackJson;
}

function addTrackOverlay(
  viewer: Cesium.Viewer,
  track: PilotTrackJson,
  heights: TrackHeightProfile,
  visibleByDefault: boolean
): Cesium.Entity {
  const positions = track.points.map(([lon, lat], idx) =>
    Cesium.Cartesian3.fromDegrees(lon, lat, heights.getHeightAt(track.chainageM[idx]))
  );
  return viewer.entities.add({
    name: "Tokaido Shinkansen OSM track",
    show: visibleByDefault,
    polyline: {
      positions,
      width: 3,
      material: Cesium.Color.fromCssColorString("#38bdf8").withAlpha(0.85)
    }
  });
}

function addStationMarkers(
  viewer: Cesium.Viewer,
  track: PilotTrackJson,
  heights: TrackHeightProfile,
  showEllipsoidLabels: boolean
): void {
  if (!showEllipsoidLabels) return;
  for (const station of track.stations) {
    const h = heights.getHeightAt(station.chainageM);
    viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(station.projectedLon, station.projectedLat, h + 15),
      point: {
        pixelSize: 8,
        color: Cesium.Color.fromCssColorString("#f8fafc"),
        outlineColor: Cesium.Color.fromCssColorString("#0284c7"),
        outlineWidth: 2
      },
      label: {
        text: station.name,
        font: "600 13px sans-serif",
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -16)
      }
    });
  }
}

async function bootstrap(): Promise<void> {
  const telemetry = new PilotTelemetry();
  telemetry.install();

  const initial = resolveInitialPilotParams(window.location.search);
  const rawToken = (import.meta.env.VITE_CESIUM_ION_TOKEN ?? "").trim();
  const hasToken = rawToken.length > 0;

  // DOM bindings
  const noTokenBanner = getRequiredElement<HTMLDivElement>("noTokenBanner");
  const replayBanner = getRequiredElement<HTMLDivElement>("replayBanner");
  const hudTrainName = getRequiredElement<HTMLSpanElement>("hudTrainName");
  const trainSelect = getRequiredElement<HTMLSelectElement>("trainSelect");
  const hudClock = getRequiredElement<HTMLDivElement>("hudClock");
  const hudNextStop = getRequiredElement<HTMLDivElement>("hudNextStop");
  const hudSpeed = getRequiredElement<HTMLDivElement>("hudSpeed");
  const debugOverlay = getRequiredElement<HTMLDivElement>("debugOverlay");
  const debugBody = getRequiredElement<HTMLDivElement>("debugBody");
  const btnNow = getRequiredElement<HTMLButtonElement>("btnNow");

  const camButtons: Record<CameraMode, HTMLButtonElement> = {
    rear: getRequiredElement<HTMLButtonElement>("camRear"),
    side: getRequiredElement<HTMLButtonElement>("camSide"),
    free: getRequiredElement<HTMLButtonElement>("camFree")
  };
  const speedButtons: Record<SpeedMultiplier, HTMLButtonElement> = {
    1: getRequiredElement<HTMLButtonElement>("speed1"),
    10: getRequiredElement<HTMLButtonElement>("speed10"),
    60: getRequiredElement<HTMLButtonElement>("speed60")
  };

  noTokenBanner.hidden = hasToken;
  replayBanner.hidden = !initial.isReplayFallback;
  debugOverlay.hidden = !initial.debug;

  // Populate train selector
  for (const train of PILOT_TIMETABLE.trains) {
    const opt = document.createElement("option");
    opt.value = train.id;
    opt.textContent = `${train.name} (${train.stops[0].departure})`;
    trainSelect.appendChild(opt);
  }

  // Load real OSM track
  const track = await loadTrackJson();
  setMotionTrack(track);

  // Configure Cesium Ion token if present (never log token)
  if (hasToken) {
    Cesium.Ion.defaultAccessToken = rawToken;
  }

  // Create Cesium Viewer:
  // - With token: globe hidden as Google Photorealistic 3D Tiles recommends.
  // - Without token: plain WGS84 ellipsoid with baseLayer=false so zero ion network calls happen.
  const viewer = new Cesium.Viewer("cesiumContainer", {
    globe: hasToken ? false : new Cesium.Globe(Cesium.Ellipsoid.WGS84),
    baseLayer: false,
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    skyAtmosphere: new Cesium.SkyAtmosphere(),
    requestRenderMode: false
  });

  if (!hasToken && viewer.scene.globe) {
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#162033");
    viewer.scene.globe.showGroundAtmosphere = false;
  }

  // Add OSM static credit to Cesium's credit display alongside Google / Cesium ion credits
  viewer.creditDisplay.addStaticCredit(
    new Cesium.Credit("© OpenStreetMap contributors, ODbL", true)
  );

  // Set daylight lighting around 06:30–08:30 JST (crisp morning sun over Tokyo Bay)
  // UTC = JST - 9h; 06:15 JST on 2026-05-15 = 2026-05-14T21:15:00Z (bright morning sun)
  viewer.clock.currentTime = Cesium.JulianDate.fromIso8601("2026-05-14T22:30:00Z");
  viewer.clock.shouldAnimate = false;

  const heights = new TrackHeightProfile(track, hasToken);
  const trainRenderer = new PilotTrain(viewer.scene, track, heights);
  const cameraController = new PilotCameraController(viewer, track, heights, initial.camera);

  // Show track ribbon in tokenless mode (or in debug mode)
  addTrackOverlay(viewer, track, heights, !hasToken || initial.debug);
  addStationMarkers(viewer, track, heights, !hasToken);

  // Runtime state
  let currentTrainId = initial.trainId;
  let simJstSeconds = initial.jstSeconds;
  let speed: SpeedMultiplier = initial.speed;
  let isLiveNow = initial.isLiveNow;
  let isReplayFallback = initial.isReplayFallback;
  let explicitTrain = initial.explicitTrain;
  let isPaused = false;
  let debugEnabled = initial.debug;
  let tilesetReady = !hasToken;
  let trainReady = false;
  let lastLeadHeightM = 48;
  let lastMotionPos: MotionPosition = positionAt(currentTrainId, simJstSeconds, { track });

  trainSelect.value = currentTrainId;

  const syncButtons = () => {
    const camMode = cameraController.getMode();
    (Object.keys(camButtons) as CameraMode[]).forEach((m) => {
      camButtons[m].setAttribute("aria-pressed", String(m === camMode));
    });
    ([1, 10, 60] as SpeedMultiplier[]).forEach((s) => {
      speedButtons[s].setAttribute("aria-pressed", String(!isLiveNow && speed === s));
    });
    btnNow.setAttribute("aria-pressed", String(isLiveNow));
    replayBanner.hidden = !isReplayFallback;
    trainSelect.value = currentTrainId;
  };

  syncButtons();

  // Position camera immediately so Google 3D Tiles start streaming around the train's location
  cameraController.update(lastMotionPos.chainage, 0);

  // Create Google Photorealistic 3D Tileset ONCE per page load (never recreate or refresh)
  let tileset: Cesium.Cesium3DTileset | null = null;
  const tilesetPromise = hasToken
    ? Cesium.createGooglePhotorealistic3DTileset(
        { onlyUsingWithGoogleGeocoder: true },
        { showCreditsOnScreen: true }
      )
        .then((ts) => {
          if (viewer.isDestroyed()) return null;
          tileset = ts;
          viewer.scene.primitives.add(ts);
          ts.tileLoad.addEventListener(() => {
            telemetry.recordTileLoadEvent();
          });
          tilesetReady = true;
          return ts;
        })
        .catch((err) => {
          console.error("[pilot] Failed to load Google Photorealistic 3D Tiles:", err);
          return null;
        })
    : Promise.resolve(null);

  // Initialize procedural 16-car Shinkansen models
  await trainRenderer.init();
  trainReady = true;

  // Trigger initial in-memory height sampling once tileset is attached and tiles begin rendering
  let lastSampleChainage = -1e9;
  let lastSampleTimeMs = 0;

  const resampleAroundTrain = async (fullCorridor = false): Promise<void> => {
    if (!hasToken || !tilesetReady || viewer.isDestroyed()) return;
    lastSampleTimeMs = performance.now();
    lastSampleChainage = lastMotionPos.chainage;
    if (fullCorridor) {
      await heights.sampleCorridor(viewer.scene, trainRenderer.primitives);
    } else {
      await heights.sampleWindow(
        viewer.scene,
        lastMotionPos.chainage,
        550,
        trainRenderer.primitives
      );
    }
  };

  void tilesetPromise.then((ts) => {
    if (!ts || viewer.isDestroyed()) return;
    // Wait briefly for initial viewport tiles to arrive, then sample local window + full corridor
    const onInitialLoaded = () => {
      ts.initialTilesLoaded.removeEventListener(onInitialLoaded);
      void resampleAroundTrain(false).then(() => resampleAroundTrain(true));
    };
    ts.initialTilesLoaded.addEventListener(onInitialLoaded);
    // Fallback timer in case initialTilesLoaded already fired
    window.setTimeout(() => {
      if (heights.sampledCount === 0 && !viewer.isDestroyed()) {
        void resampleAroundTrain(false).then(() => resampleAroundTrain(true));
      }
    }, 2500);
  });

  // UI event handlers
  const setCameraMode = (mode: CameraMode) => {
    cameraController.setMode(mode, true);
    syncButtons();
  };

  const setSpeedMultiplier = (nextSpeed: SpeedMultiplier) => {
    speed = nextSpeed;
    isLiveNow = false;
    syncButtons();
  };

  const activateNowMode = () => {
    const nowJst = getCurrentJstSeconds();
    const active = findActiveTrainsAt(nowJst);
    explicitTrain = false;
    if (active.length > 0) {
      isLiveNow = true;
      isReplayFallback = false;
      speed = 1;
      simJstSeconds = nowJst;
      currentTrainId = pickTrainForTime(nowJst).id;
    } else {
      isLiveNow = false;
      isReplayFallback = true;
      speed = 1;
      simJstSeconds = REPLAY_START_JST_SECONDS;
      currentTrainId = PILOT_TIMETABLE.trains[0].id;
    }
    cameraController.requestSnap();
    syncButtons();
    void resampleAroundTrain(false);
  };

  camButtons.rear.addEventListener("click", () => setCameraMode("rear"));
  camButtons.side.addEventListener("click", () => setCameraMode("side"));
  camButtons.free.addEventListener("click", () => setCameraMode("free"));

  speedButtons[1].addEventListener("click", () => setSpeedMultiplier(1));
  speedButtons[10].addEventListener("click", () => setSpeedMultiplier(10));
  speedButtons[60].addEventListener("click", () => setSpeedMultiplier(60));
  btnNow.addEventListener("click", activateNowMode);

  trainSelect.addEventListener("change", () => {
    const chosen = findTrain(trainSelect.value);
    if (!chosen) return;
    currentTrainId = chosen.id;
    explicitTrain = true;
    isReplayFallback = false;
    const pos = positionAt(currentTrainId, simJstSeconds, { track });
    if (pos.state === "before" || pos.state === "after") {
      // Jump to 2 min before chosen train's Tokyo departure so user sees it right away
      simJstSeconds = parseJstTimeToSeconds(chosen.stops[0].departure) - 120;
      isLiveNow = false;
    }
    cameraController.requestSnap();
    syncButtons();
    void resampleAroundTrain(false);
  });

  window.addEventListener("keydown", (event) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLSelectElement ||
      event.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (event.key === "1") setCameraMode("rear");
    else if (event.key === "2") setCameraMode("side");
    else if (event.key === "3") setCameraMode("free");
  });

  // Expose deterministic QA hook (lets Playwright inspect/switch views without recreating tileset)
  window.__pilot = {
    setTime(timeStr: string) {
      simJstSeconds = parseJstTimeToSeconds(timeStr);
      isLiveNow = false;
      isReplayFallback = false;
      if (!explicitTrain) {
        currentTrainId = pickTrainForTime(simJstSeconds).id;
      }
      cameraController.requestSnap();
      syncButtons();
      void resampleAroundTrain(false);
    },
    setTrain(nameOrId: string) {
      const found = findTrain(nameOrId);
      if (!found) throw new Error(`Train not found: ${nameOrId}`);
      currentTrainId = found.id;
      explicitTrain = true;
      cameraController.requestSnap();
      syncButtons();
      void resampleAroundTrain(false);
    },
    setCamera(mode: CameraMode) {
      setCameraMode(mode);
    },
    setSpeed(s: SpeedMultiplier) {
      setSpeedMultiplier(s);
    },
    setPaused(paused: boolean) {
      isPaused = paused;
    },
    setDebug(enabled: boolean) {
      debugEnabled = enabled;
      debugOverlay.hidden = !enabled;
    },
    getTelemetry() {
      return telemetry.snapshot();
    },
    getState() {
      return {
        hasToken,
        tilesetReady,
        tilesLoaded: tileset ? tileset.tilesLoaded : true,
        trainReady,
        trainName: lastMotionPos.trainName,
        jstTime: formatJstSeconds(simJstSeconds),
        camera: cameraController.getMode(),
        speed,
        chainageM: Math.round(lastMotionPos.chainage * 10) / 10,
        speedKmh: Math.round(lastMotionPos.speedMps * 3.6 * 10) / 10,
        motionState: lastMotionPos.state,
        heightM: Math.round(lastLeadHeightM * 10) / 10,
        sampledHeights: heights.sampledCount
      };
    },
    async resampleNow() {
      await resampleAroundTrain(false);
    }
  };

  // Main render loop (attached to Cesium preRender for synchronized camera & train updates)
  let prevFrameMs = performance.now();
  let lastHudUpdateMs = 0;

  viewer.scene.preRender.addEventListener(() => {
    const nowMs = performance.now();
    const dtSec = Math.max(0, Math.min(0.25, (nowMs - prevFrameMs) / 1000));
    prevFrameMs = nowMs;
    telemetry.recordFrame(nowMs);

    if (isLiveNow) {
      simJstSeconds = getCurrentJstSeconds();
      const active = findActiveTrainsAt(simJstSeconds);
      if (active.length === 0) {
        isLiveNow = false;
        isReplayFallback = true;
        simJstSeconds = REPLAY_START_JST_SECONDS;
        currentTrainId = PILOT_TIMETABLE.trains[0].id;
        cameraController.requestSnap();
        syncButtons();
      } else if (!explicitTrain) {
        const currentPos = positionAt(currentTrainId, simJstSeconds, { track });
        if (currentPos.state === "after" || currentPos.state === "before") {
          currentTrainId = pickTrainForTime(simJstSeconds).id;
          cameraController.requestSnap();
          syncButtons();
        }
      }
    } else if (!isPaused) {
      simJstSeconds += dtSec * speed;
      if (isReplayFallback && simJstSeconds > REPLAY_END_JST_SECONDS) {
        simJstSeconds = REPLAY_START_JST_SECONDS;
        currentTrainId = PILOT_TIMETABLE.trains[0].id;
        cameraController.requestSnap();
        syncButtons();
      } else if (!explicitTrain) {
        const curPos = positionAt(currentTrainId, simJstSeconds, { track });
        if (curPos.state === "after") {
          const next = pickTrainForTime(simJstSeconds);
          if (next.id !== currentTrainId) {
            currentTrainId = next.id;
            cameraController.requestSnap();
            syncButtons();
          }
        }
      }
    }

    const pos = positionAt(currentTrainId, simJstSeconds, { track });
    lastMotionPos = pos;

    const visible = pos.state === "dwell" || pos.state === "moving";
    const leadPose = trainRenderer.update(pos.chainage, visible);
    lastLeadHeightM = leadPose.heightM;

    cameraController.update(pos.chainage, dtSec);

    // Periodically refine in-memory tile heights around the train as high-LOD tiles load
    if (
      hasToken &&
      tilesetReady &&
      (Math.abs(pos.chainage - lastSampleChainage) > 120 || nowMs - lastSampleTimeMs > 2500)
    ) {
      void resampleAroundTrain(false);
    }

    // Throttle DOM HUD updates to ~6 Hz
    if (nowMs - lastHudUpdateMs >= 160) {
      lastHudUpdateMs = nowMs;
      hudTrainName.textContent = pos.trainName;
      hudClock.textContent = `${formatJstSeconds(simJstSeconds)} JST`;
      hudNextStop.textContent = formatNextStopLabel(pos);
      const kmh = Math.round(pos.speedMps * 3.6);
      hudSpeed.textContent = `${kmh} км/ч`;

      if (debugEnabled) {
        const snap = telemetry.snapshot();
        const sample = sampleTrackAt(track, pos.chainage);
        const tilesPending = tileset ? tileset.tilesLoaded : true;
        debugBody.innerHTML = [
          `root loads: <b>${snap.rootLoads}</b>`,
          `tile requests: <b>${snap.tileRequests}</b>`,
          `tileset loaded: ${snap.tilesetLoadedTiles} (${tilesPending ? "idle" : "loading"})`,
          `FPS: <b>${snap.fps.toFixed(1)}</b> · t=${snap.elapsedSec.toFixed(0)}s`,
          `chainage: ${pos.chainage.toFixed(0)} m (${pos.state})`,
          `height: ${lastLeadHeightM.toFixed(1)} m (${heights.sampledCount}/${heights.totalPoints})`,
          `span: ${sample.tunnel ? "TUNNEL" : sample.bridge ? "BRIDGE" : "GROUND"} · cam=${cameraController.getMode()}`
        ].join("<br>");
      }
    }
  });
}

bootstrap().catch((err) => {
  console.error("[pilot] Bootstrap failed:", err);
});
