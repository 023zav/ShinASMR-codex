import {
  DEFAULT_MOTION_CONFIG,
  PILOT_TIMETABLE,
  findTrain,
  getTrainActiveWindow,
  parseJstTimeToSeconds,
  type TimetableTrain
} from "./motion";

export type CameraMode = "rear" | "side" | "free";
export type SpeedMultiplier = 1 | 10 | 60;

export const REPLAY_START_JST_SECONDS = parseJstTimeToSeconds("05:55:00");
export const REPLAY_END_JST_SECONDS = parseJstTimeToSeconds("07:33:00");

export function getCurrentJstSeconds(now: Date = new Date()): number {
  const utcSeconds =
    now.getUTCHours() * 3600 +
    now.getUTCMinutes() * 60 +
    now.getUTCSeconds() +
    now.getUTCMilliseconds() / 1000;
  return (utcSeconds + 9 * 3600) % 86400;
}

export function findActiveTrainsAt(jstSeconds: number): TimetableTrain[] {
  return PILOT_TIMETABLE.trains.filter((train) => {
    const win = getTrainActiveWindow(train, DEFAULT_MOTION_CONFIG);
    return jstSeconds >= win.startS && jstSeconds <= win.endS;
  });
}

export function pickTrainForTime(jstSeconds: number, preferredId?: string | null): TimetableTrain {
  if (preferredId) {
    const exact = findTrain(preferredId);
    if (exact) return exact;
  }
  const active = findActiveTrainsAt(jstSeconds);
  if (active.length > 0) {
    // Prefer a train that has already departed Tokyo if multiple are active
    const moving = active.find((t) => jstSeconds >= parseJstTimeToSeconds(t.stops[0].departure));
    return moving ?? active[0];
  }
  return PILOT_TIMETABLE.trains[0];
}

export type InitialPilotParams = {
  jstSeconds: number;
  trainId: string;
  speed: SpeedMultiplier;
  camera: CameraMode;
  debug: boolean;
  isLiveNow: boolean;
  isReplayFallback: boolean;
  explicitTrain: boolean;
};

function parseCameraParam(raw: string | null): CameraMode {
  if (!raw) return "rear";
  const v = raw.trim().toLowerCase();
  if (v === "2" || v === "side" || v === "lateral") return "side";
  if (v === "3" || v === "free") return "free";
  return "rear";
}

function parseSpeedParam(raw: string | null): SpeedMultiplier {
  if (!raw) return 1;
  const n = Number(raw);
  if (n === 10) return 10;
  if (n === 60) return 60;
  return 1;
}

export function resolveInitialPilotParams(
  search: string,
  now: Date = new Date()
): InitialPilotParams {
  const params = new URLSearchParams(search);
  const rawTime = params.get("t");
  const rawTrain = params.get("train");
  const camera = parseCameraParam(params.get("cam"));
  const speed = parseSpeedParam(params.get("speed"));
  const debug = params.has("debug") && params.get("debug") !== "0" && params.get("debug") !== "false";

  const requestedTrain = rawTrain ? findTrain(rawTrain) : undefined;

  if (rawTime) {
    let parsedSeconds: number;
    try {
      parsedSeconds = parseJstTimeToSeconds(rawTime);
    } catch {
      parsedSeconds = REPLAY_START_JST_SECONDS;
    }
    const train = requestedTrain ?? pickTrainForTime(parsedSeconds);
    return {
      jstSeconds: parsedSeconds,
      trainId: train.id,
      speed,
      camera,
      debug,
      isLiveNow: false,
      isReplayFallback: false,
      explicitTrain: Boolean(requestedTrain)
    };
  }

  // Mode "Сейчас"
  const nowJst = getCurrentJstSeconds(now);
  const activeNow = findActiveTrainsAt(nowJst);

  if (requestedTrain) {
    const win = getTrainActiveWindow(requestedTrain, DEFAULT_MOTION_CONFIG);
    if (nowJst >= win.startS && nowJst <= win.endS) {
      return {
        jstSeconds: nowJst,
        trainId: requestedTrain.id,
        speed: 1,
        camera,
        debug,
        isLiveNow: true,
        isReplayFallback: false,
        explicitTrain: true
      };
    }
    // Requested train isn't running right now -> start 5 min before its Tokyo departure
    return {
      jstSeconds: win.tokyoDepS - 300,
      trainId: requestedTrain.id,
      speed,
      camera,
      debug,
      isLiveNow: false,
      isReplayFallback: true,
      explicitTrain: true
    };
  }

  if (activeNow.length > 0) {
    const train = pickTrainForTime(nowJst);
    return {
      jstSeconds: nowJst,
      trainId: train.id,
      speed: 1,
      camera,
      debug,
      isLiveNow: true,
      isReplayFallback: false,
      explicitTrain: false
    };
  }

  // Outside morning pilot window -> show banner & replay morning from 05:55 JST at 1x
  return {
    jstSeconds: REPLAY_START_JST_SECONDS,
    trainId: PILOT_TIMETABLE.trains[0].id,
    speed,
    camera,
    debug,
    isLiveNow: false,
    isReplayFallback: true,
    explicitTrain: false
  };
}
