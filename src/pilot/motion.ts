import timetableJson from "./timetable.json";
import type { PilotTrackJson, StationId } from "./track";

export type TimetableStop = {
  stationId: StationId;
  stationName: string;
  arrival: string | null;
  departure: string;
  estimated?: boolean;
  platform?: string;
  arrivalSource?: string;
};

export type TimetableTrain = {
  id: string;
  name: string;
  serviceType: "Nozomi" | "Hikari" | "Kodama";
  stops: TimetableStop[];
};

export type PilotTimetable = {
  source: string;
  kodamaDetailSource: string;
  effectiveDate: string;
  timezone: string;
  direction: "westbound";
  note: string;
  trains: TimetableTrain[];
};

export type MotionState = "before" | "dwell" | "moving" | "after";

export type MotionPosition = {
  trainId: string;
  trainName: string;
  chainage: number;
  speedMps: number;
  state: MotionState;
  nextStop: string;
  currentStation: string | null;
  dwellIllustrative: boolean;
};

export type SegmentCapMap = {
  /** Tokyo → Shinagawa speed cap in km/h (assumed, not official) */
  tokyoToShinagawaKmh: number;
  /** Shinagawa → Shin-Yokohama speed cap in km/h (assumed, not official) */
  shinagawaToShinYokohamaKmh: number;
};

export type MotionConfig = {
  /** Service acceleration in m/s² */
  accelMps2: number;
  /** Service deceleration in m/s² */
  decelMps2: number;
  /** Illustrative waiting time at Tokyo before published departure (seconds) */
  tokyoPreDwellSeconds: number;
  /** Brief departure roll-out window after Shin-Yokohama before state becomes "after" */
  exitRunoutSeconds: number;
  /** Per-segment speed caps — assumed, not official */
  segmentCapsKmh: SegmentCapMap;
  /** Optional custom logger (defaults to console.warn) */
  onStretchWarning?: (message: string) => void;
};

export const DEFAULT_MOTION_CONFIG: MotionConfig = {
  accelMps2: 0.72,
  decelMps2: 0.75,
  tokyoPreDwellSeconds: 600,
  exitRunoutSeconds: 15,
  // assumed, not official
  segmentCapsKmh: {
    tokyoToShinagawaKmh: 110, // assumed, not official
    shinagawaToShinYokohamaKmh: 170 // assumed, not official
  }
};

// Default station chainages matching public/pilot/track.json; overridden via setMotionTrack().
const DEFAULT_STATION_CHAINAGES: Record<StationId, number> = {
  tokyo: 202.73,
  shinagawa: 6776.87,
  "shin-yokohama": 25758.33
};

let activeStationChainages: Record<StationId, number> = { ...DEFAULT_STATION_CHAINAGES };
let activeTrackMaxChainage = 26148.33;

export const PILOT_TIMETABLE: PilotTimetable = timetableJson as PilotTimetable;

export function setMotionTrack(track: PilotTrackJson): void {
  const map: Record<StationId, number> = { ...DEFAULT_STATION_CHAINAGES };
  for (const s of track.stations) {
    map[s.id] = s.chainageM;
  }
  activeStationChainages = map;
  activeTrackMaxChainage = track.totalLengthM;
}

export function parseJstTimeToSeconds(timeStr: string): number {
  const parts = timeStr.trim().split(":").map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid JST time string: "${timeStr}"`);
  }
  const [h, m, s = 0] = parts;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s >= 60) {
    throw new Error(`Out-of-range JST time string: "${timeStr}"`);
  }
  return h * 3600 + m * 60 + s;
}

export function formatJstSeconds(jstSeconds: number): string {
  const wrapped = ((Math.floor(jstSeconds) % 86400) + 86400) % 86400;
  const h = Math.floor(wrapped / 3600);
  const m = Math.floor((wrapped % 3600) / 60);
  const s = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function findTrain(trainIdOrName: string): TimetableTrain | undefined {
  const norm = trainIdOrName.trim().toLowerCase();
  return PILOT_TIMETABLE.trains.find(
    (t) => t.id.toLowerCase() === norm || t.name.toLowerCase() === norm
  );
}

export type TrapezoidProfile = {
  distanceM: number;
  durationS: number;
  cruiseMps: number;
  accelTimeS: number;
  cruiseTimeS: number;
  decelTimeS: number;
  accelDistM: number;
  cruiseDistM: number;
  stretched: boolean;
};

/**
 * Solves a trapezoidal (or triangular if short) velocity profile from rest to rest
 * over `distanceM` in `scheduledDurationS`, never exceeding `maxSpeedMps`.
 * If `maxSpeedMps` makes `scheduledDurationS` physically impossible, returns a
 * stretched profile capped at `maxSpeedMps` with `stretched = true`.
 */
export function solveTrapezoidProfile(
  distanceM: number,
  scheduledDurationS: number,
  accelMps2: number,
  decelMps2: number,
  maxSpeedMps: number
): TrapezoidProfile {
  if (distanceM <= 0) {
    return {
      distanceM: 0,
      durationS: Math.max(0, scheduledDurationS),
      cruiseMps: 0,
      accelTimeS: 0,
      cruiseTimeS: Math.max(0, scheduledDurationS),
      decelTimeS: 0,
      accelDistM: 0,
      cruiseDistM: 0,
      stretched: false
    };
  }

  const K = 1 / (2 * accelMps2) + 1 / (2 * decelMps2);
  const discriminant = scheduledDurationS * scheduledDurationS - 4 * K * distanceM;

  if (discriminant >= 0 && scheduledDurationS > 0) {
    const vReq = (scheduledDurationS - Math.sqrt(discriminant)) / (2 * K);
    if (vReq <= maxSpeedMps + 1e-9) {
      const cruiseMps = Math.min(vReq, maxSpeedMps);
      const accelTimeS = cruiseMps / accelMps2;
      const decelTimeS = cruiseMps / decelMps2;
      const cruiseTimeS = Math.max(0, scheduledDurationS - accelTimeS - decelTimeS);
      const accelDistM = 0.5 * accelMps2 * accelTimeS * accelTimeS;
      const cruiseDistM = cruiseMps * cruiseTimeS;
      return {
        distanceM,
        durationS: accelTimeS + cruiseTimeS + decelTimeS,
        cruiseMps,
        accelTimeS,
        cruiseTimeS,
        decelTimeS,
        accelDistM,
        cruiseDistM,
        stretched: false
      };
    }
  }

  // Capped profile (stretched duration, never exceeds maxSpeedMps)
  const vTriPeak = Math.sqrt(distanceM / K);
  const cruiseMps = Math.min(maxSpeedMps, vTriPeak);
  const accelTimeS = cruiseMps / accelMps2;
  const decelTimeS = cruiseMps / decelMps2;
  const accelDistM = 0.5 * accelMps2 * accelTimeS * accelTimeS;
  const decelDistM = 0.5 * decelMps2 * decelTimeS * decelTimeS;
  const cruiseDistM = Math.max(0, distanceM - accelDistM - decelDistM);
  const cruiseTimeS = cruiseMps > 0 ? cruiseDistM / cruiseMps : 0;

  return {
    distanceM,
    durationS: accelTimeS + cruiseTimeS + decelTimeS,
    cruiseMps,
    accelTimeS,
    cruiseTimeS,
    decelTimeS,
    accelDistM,
    cruiseDistM,
    stretched: true
  };
}

function evalTrapezoid(
  profile: TrapezoidProfile,
  elapsedS: number,
  accelMps2: number,
  decelMps2: number
): { offsetM: number; speedMps: number } {
  const t = Math.max(0, Math.min(profile.durationS, elapsedS));
  if (t <= profile.accelTimeS) {
    return {
      offsetM: 0.5 * accelMps2 * t * t,
      speedMps: Math.min(profile.cruiseMps, accelMps2 * t)
    };
  }
  const cruiseEnd = profile.accelTimeS + profile.cruiseTimeS;
  if (t <= cruiseEnd) {
    return {
      offsetM: profile.accelDistM + profile.cruiseMps * (t - profile.accelTimeS),
      speedMps: profile.cruiseMps
    };
  }
  const rem = Math.max(0, profile.durationS - t);
  return {
    offsetM: Math.max(0, profile.distanceM - 0.5 * decelMps2 * rem * rem),
    speedMps: Math.min(profile.cruiseMps, decelMps2 * rem)
  };
}

export type PositionOptions = {
  track?: PilotTrackJson;
  config?: Omit<Partial<MotionConfig>, "segmentCapsKmh"> & {
    segmentCapsKmh?: Partial<SegmentCapMap>;
  };
};

function mergeConfig(overrides?: PositionOptions["config"]): MotionConfig {
  if (!overrides) return DEFAULT_MOTION_CONFIG;
  return {
    accelMps2: overrides.accelMps2 ?? DEFAULT_MOTION_CONFIG.accelMps2,
    decelMps2: overrides.decelMps2 ?? DEFAULT_MOTION_CONFIG.decelMps2,
    tokyoPreDwellSeconds:
      overrides.tokyoPreDwellSeconds ?? DEFAULT_MOTION_CONFIG.tokyoPreDwellSeconds,
    exitRunoutSeconds: overrides.exitRunoutSeconds ?? DEFAULT_MOTION_CONFIG.exitRunoutSeconds,
    segmentCapsKmh: {
      tokyoToShinagawaKmh:
        overrides.segmentCapsKmh?.tokyoToShinagawaKmh ??
        DEFAULT_MOTION_CONFIG.segmentCapsKmh.tokyoToShinagawaKmh,
      shinagawaToShinYokohamaKmh:
        overrides.segmentCapsKmh?.shinagawaToShinYokohamaKmh ??
        DEFAULT_MOTION_CONFIG.segmentCapsKmh.shinagawaToShinYokohamaKmh
    },
    onStretchWarning: overrides.onStretchWarning
  };
}

type ResolvedSegment = {
  fromStation: TimetableStop;
  toStation: TimetableStop;
  startChainageM: number;
  endChainageM: number;
  departureS: number;
  arrivalS: number;
  maxSpeedMps: number;
  profile: TrapezoidProfile;
};

type ResolvedTrainTimeline = {
  train: TimetableTrain;
  tokyoWaitStartS: number;
  tokyoDepS: number;
  tokyoChainageM: number;
  segments: ResolvedSegment[];
  shinYokohamaArrS: number;
  shinYokohamaDepS: number;
  shinYokohamaChainageM: number;
  exitEndS: number;
  exitMaxSpeedMps: number;
  trackMaxChainageM: number;
};

const warnedSegments = new Set<string>();

function resolveTimeline(
  train: TimetableTrain,
  stationChainages: Record<StationId, number>,
  trackMaxChainageM: number,
  config: MotionConfig
): ResolvedTrainTimeline {
  const [tokyoStop, shinagawaStop, shinYokoStop] = train.stops;
  const tokyoDepS = parseJstTimeToSeconds(tokyoStop.departure);
  const shinagawaArrSchedS = parseJstTimeToSeconds(shinagawaStop.arrival ?? shinagawaStop.departure);
  const shinagawaDepSchedS = parseJstTimeToSeconds(shinagawaStop.departure);
  const shinYokoArrSchedS = parseJstTimeToSeconds(shinYokoStop.arrival ?? shinYokoStop.departure);
  const shinYokoDepSchedS = parseJstTimeToSeconds(shinYokoStop.departure);

  const tokyoCh = stationChainages.tokyo;
  const shinagawaCh = stationChainages.shinagawa;
  const shinYokoCh = stationChainages["shin-yokohama"];

  const warn = (key: string, msg: string) => {
    if (config.onStretchWarning) {
      config.onStretchWarning(msg);
      return;
    }
    if (!warnedSegments.has(key)) {
      warnedSegments.add(key);
      console.warn(msg);
    }
  };

  // Segment 1: Tokyo -> Shinagawa
  const seg1Dist = shinagawaCh - tokyoCh;
  const seg1MaxMps = config.segmentCapsKmh.tokyoToShinagawaKmh / 3.6;
  const seg1Profile = solveTrapezoidProfile(
    seg1Dist,
    shinagawaArrSchedS - tokyoDepS,
    config.accelMps2,
    config.decelMps2,
    seg1MaxMps
  );
  const shinagawaArrS = tokyoDepS + seg1Profile.durationS;
  if (seg1Profile.stretched) {
    warn(
      `${train.id}:seg1:${config.segmentCapsKmh.tokyoToShinagawaKmh}`,
      `[pilot/motion] ${train.name} Tokyo→Shinagawa stretched to ${seg1Profile.durationS.toFixed(1)}s (cap ${config.segmentCapsKmh.tokyoToShinagawaKmh} km/h)`
    );
  }

  // Preserve at least scheduled dwell if segment 1 stretched past scheduled departure
  const shinagawaDepS = Math.max(
    shinagawaDepSchedS,
    shinagawaArrS + Math.max(0, shinagawaDepSchedS - shinagawaArrSchedS)
  );

  // Segment 2: Shinagawa -> Shin-Yokohama
  const seg2Dist = shinYokoCh - shinagawaCh;
  const seg2MaxMps = config.segmentCapsKmh.shinagawaToShinYokohamaKmh / 3.6;
  const seg2Profile = solveTrapezoidProfile(
    seg2Dist,
    Math.max(1, shinYokoArrSchedS - shinagawaDepS),
    config.accelMps2,
    config.decelMps2,
    seg2MaxMps
  );
  const shinYokohamaArrS = shinagawaDepS + seg2Profile.durationS;
  if (seg2Profile.stretched) {
    warn(
      `${train.id}:seg2:${config.segmentCapsKmh.shinagawaToShinYokohamaKmh}`,
      `[pilot/motion] ${train.name} Shinagawa→Shin-Yokohama stretched to ${seg2Profile.durationS.toFixed(1)}s (cap ${config.segmentCapsKmh.shinagawaToShinYokohamaKmh} km/h)`
    );
  }

  const shinYokohamaDepS = Math.max(
    shinYokoDepSchedS,
    shinYokohamaArrS + Math.max(0, shinYokoDepSchedS - shinYokoArrSchedS)
  );

  return {
    train,
    tokyoWaitStartS: tokyoDepS - config.tokyoPreDwellSeconds,
    tokyoDepS,
    tokyoChainageM: tokyoCh,
    segments: [
      {
        fromStation: tokyoStop,
        toStation: shinagawaStop,
        startChainageM: tokyoCh,
        endChainageM: shinagawaCh,
        departureS: tokyoDepS,
        arrivalS: shinagawaArrS,
        maxSpeedMps: seg1MaxMps,
        profile: seg1Profile
      },
      {
        fromStation: shinagawaStop,
        toStation: shinYokoStop,
        startChainageM: shinagawaCh,
        endChainageM: shinYokoCh,
        departureS: shinagawaDepS,
        arrivalS: shinYokohamaArrS,
        maxSpeedMps: seg2MaxMps,
        profile: seg2Profile
      }
    ],
    shinYokohamaArrS,
    shinYokohamaDepS,
    shinYokohamaChainageM: shinYokoCh,
    exitEndS: shinYokohamaDepS + config.exitRunoutSeconds,
    exitMaxSpeedMps: seg2MaxMps,
    trackMaxChainageM
  };
}

/**
 * Pure motion query for any train in the pilot timetable at `jstSeconds` (seconds since 00:00 JST).
 */
export function positionAt(
  trainId: string,
  jstSeconds: number,
  options?: PositionOptions
): MotionPosition {
  const train = findTrain(trainId);
  if (!train) {
    throw new Error(`Unknown pilot train: "${trainId}"`);
  }

  let stationChainages = activeStationChainages;
  let trackMax = activeTrackMaxChainage;
  if (options?.track) {
    const map: Record<StationId, number> = { ...DEFAULT_STATION_CHAINAGES };
    for (const s of options.track.stations) {
      map[s.id] = s.chainageM;
    }
    stationChainages = map;
    trackMax = options.track.totalLengthM;
  }

  const config = mergeConfig(options?.config);
  const timeline = resolveTimeline(train, stationChainages, trackMax, config);

  // Before illustrative waiting window at Tokyo
  if (jstSeconds < timeline.tokyoWaitStartS) {
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: timeline.tokyoChainageM,
      speedMps: 0,
      state: "before",
      nextStop: "Tokyo",
      currentStation: null,
      dwellIllustrative: false
    };
  }

  // Illustrative pre-departure dwell at Tokyo (10 min before departure)
  if (jstSeconds < timeline.tokyoDepS) {
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: timeline.tokyoChainageM,
      speedMps: 0,
      state: "dwell",
      nextStop: "Shinagawa",
      currentStation: "Tokyo",
      dwellIllustrative: true
    };
  }

  // Moving Tokyo -> Shinagawa
  const seg1 = timeline.segments[0];
  if (jstSeconds < seg1.arrivalS) {
    const sample = evalTrapezoid(
      seg1.profile,
      jstSeconds - seg1.departureS,
      config.accelMps2,
      config.decelMps2
    );
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: seg1.startChainageM + sample.offsetM,
      speedMps: sample.speedMps,
      state: "moving",
      nextStop: "Shinagawa",
      currentStation: null,
      dwellIllustrative: false
    };
  }

  // Dwell at Shinagawa
  const seg2 = timeline.segments[1];
  if (jstSeconds < seg2.departureS) {
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: seg2.startChainageM,
      speedMps: 0,
      state: "dwell",
      nextStop: "Shin-Yokohama",
      currentStation: "Shinagawa",
      dwellIllustrative: false
    };
  }

  // Moving Shinagawa -> Shin-Yokohama
  if (jstSeconds < seg2.arrivalS) {
    const sample = evalTrapezoid(
      seg2.profile,
      jstSeconds - seg2.departureS,
      config.accelMps2,
      config.decelMps2
    );
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: seg2.startChainageM + sample.offsetM,
      speedMps: sample.speedMps,
      state: "moving",
      nextStop: "Shin-Yokohama",
      currentStation: null,
      dwellIllustrative: false
    };
  }

  // Dwell at Shin-Yokohama
  if (jstSeconds < timeline.shinYokohamaDepS) {
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: timeline.shinYokohamaChainageM,
      speedMps: 0,
      state: "dwell",
      nextStop: "Shin-Yokohama",
      currentStation: "Shin-Yokohama",
      dwellIllustrative: false
    };
  }

  // Brief departure roll-out from Shin-Yokohama (transitions dwell -> moving cleanly at published departure)
  if (jstSeconds <= timeline.exitEndS) {
    const dt = jstSeconds - timeline.shinYokohamaDepS;
    const speedMps = Math.min(timeline.exitMaxSpeedMps, config.accelMps2 * dt);
    const offsetM = Math.min(
      Math.max(0, timeline.trackMaxChainageM - timeline.shinYokohamaChainageM),
      0.5 * config.accelMps2 * dt * dt
    );
    return {
      trainId: train.id,
      trainName: train.name,
      chainage: timeline.shinYokohamaChainageM + offsetM,
      speedMps,
      state: "moving",
      nextStop: "За пределами пилота (Odawara / Nagoya)",
      currentStation: null,
      dwellIllustrative: false
    };
  }

  // Past pilot segment
  return {
    trainId: train.id,
    trainName: train.name,
    chainage: timeline.shinYokohamaChainageM,
    speedMps: 0,
    state: "after",
    nextStop: "За пределами пилота",
    currentStation: null,
    dwellIllustrative: false
  };
}

export function getTrainActiveWindow(
  train: TimetableTrain,
  config: MotionConfig = DEFAULT_MOTION_CONFIG
): { startS: number; endS: number; tokyoDepS: number; shinYokoDepS: number } {
  const tokyoDepS = parseJstTimeToSeconds(train.stops[0].departure);
  const shinYokoDepS = parseJstTimeToSeconds(train.stops[train.stops.length - 1].departure);
  return {
    startS: tokyoDepS - config.tokyoPreDwellSeconds,
    endS: shinYokoDepS,
    tokyoDepS,
    shinYokoDepS
  };
}
