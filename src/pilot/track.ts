export type StationId = "tokyo" | "shinagawa" | "shin-yokohama";

export type TrackStation = {
  id: StationId;
  name: string;
  lon: number;
  lat: number;
  projectedLon: number;
  projectedLat: number;
  chainageM: number;
  platformNote: string;
};

export type TrackSpan = {
  tunnel: boolean;
  bridge: boolean;
  wayId: number;
};

export type PilotTrackJson = {
  line: string;
  direction: "westbound";
  trackBasis: string;
  fetchedAt: string;
  licence: string;
  source: string;
  totalLengthM: number;
  tokyoToShinYokohamaM: number;
  osmWayIds: number[];
  stations: TrackStation[];
  points: [number, number][];
  chainageM: number[];
  spans: TrackSpan[];
};

export type TrackSample = {
  chainageM: number;
  lon: number;
  lat: number;
  headingDeg: number;
  spanIndex: number;
  tunnel: boolean;
  bridge: boolean;
  /** 1.0 = fully visible outside tunnel, 0.0 = hidden inside tunnel */
  visibility: number;
};

const EARTH_RADIUS_M = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TUNNEL_FADE_MARGIN_M = 25;

export function haversineM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

export function bearingDeg(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export function getStationById(track: PilotTrackJson, id: StationId): TrackStation {
  const station = track.stations.find((s) => s.id === id);
  if (!station) {
    throw new Error(`Station "${id}" not found in track.json`);
  }
  return station;
}

export function findSpanIndex(chainageM: number[], targetM: number): number {
  const maxSpan = chainageM.length - 2;
  if (targetM <= chainageM[0]) return 0;
  if (targetM >= chainageM[maxSpan + 1]) return maxSpan;

  let lo = 0;
  let hi = maxSpan;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (targetM < chainageM[mid]) {
      hi = mid - 1;
    } else if (targetM > chainageM[mid + 1]) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(maxSpan, lo));
}

type TunnelInterval = { startM: number; endM: number };
const tunnelCache = new WeakMap<PilotTrackJson, TunnelInterval[]>();

export function getTunnelIntervals(track: PilotTrackJson): TunnelInterval[] {
  const cached = tunnelCache.get(track);
  if (cached) return cached;

  const intervals: TunnelInterval[] = [];
  let currentStart: number | null = null;
  for (let i = 0; i < track.spans.length; i++) {
    if (track.spans[i].tunnel) {
      if (currentStart === null) {
        currentStart = track.chainageM[i];
      }
    } else if (currentStart !== null) {
      intervals.push({ startM: currentStart, endM: track.chainageM[i] });
      currentStart = null;
    }
  }
  if (currentStart !== null) {
    intervals.push({ startM: currentStart, endM: track.chainageM[track.spans.length] });
  }
  tunnelCache.set(track, intervals);
  return intervals;
}

export function tunnelVisibilityAt(track: PilotTrackJson, chainageM: number): number {
  const intervals = getTunnelIntervals(track);
  for (const interval of intervals) {
    if (chainageM >= interval.startM && chainageM <= interval.endM) {
      return 0;
    }
    const distToStart = interval.startM - chainageM;
    if (distToStart > 0 && distToStart < TUNNEL_FADE_MARGIN_M) {
      return distToStart / TUNNEL_FADE_MARGIN_M;
    }
    const distFromEnd = chainageM - interval.endM;
    if (distFromEnd > 0 && distFromEnd < TUNNEL_FADE_MARGIN_M) {
      return distFromEnd / TUNNEL_FADE_MARGIN_M;
    }
  }
  return 1;
}

export function sampleTrackAt(track: PilotTrackJson, rawChainageM: number): TrackSample {
  const total = track.chainageM[track.chainageM.length - 1];
  const c = Math.max(0, Math.min(total, rawChainageM));
  const idx = findSpanIndex(track.chainageM, c);
  const c0 = track.chainageM[idx];
  const c1 = track.chainageM[idx + 1];
  const spanLen = c1 - c0;
  const t = spanLen > 0 ? Math.max(0, Math.min(1, (c - c0) / spanLen)) : 0;

  const p0 = track.points[idx];
  const p1 = track.points[idx + 1];
  const lon = p0[0] + (p1[0] - p0[0]) * t;
  const lat = p0[1] + (p1[1] - p0[1]) * t;

  // Compute smooth local heading over a ±15 m chord when away from boundaries
  const aheadC = Math.min(total, c + 15);
  const behindC = Math.max(0, c - 15);
  let headingDeg: number;
  if (aheadC - behindC > 1) {
    const idxA = findSpanIndex(track.chainageM, aheadC);
    const tA =
      track.chainageM[idxA + 1] > track.chainageM[idxA]
        ? (aheadC - track.chainageM[idxA]) / (track.chainageM[idxA + 1] - track.chainageM[idxA])
        : 0;
    const lonA =
      track.points[idxA][0] + (track.points[idxA + 1][0] - track.points[idxA][0]) * tA;
    const latA =
      track.points[idxA][1] + (track.points[idxA + 1][1] - track.points[idxA][1]) * tA;

    const idxB = findSpanIndex(track.chainageM, behindC);
    const tB =
      track.chainageM[idxB + 1] > track.chainageM[idxB]
        ? (behindC - track.chainageM[idxB]) / (track.chainageM[idxB + 1] - track.chainageM[idxB])
        : 0;
    const lonB =
      track.points[idxB][0] + (track.points[idxB + 1][0] - track.points[idxB][0]) * tB;
    const latB =
      track.points[idxB][1] + (track.points[idxB + 1][1] - track.points[idxB][1]) * tB;

    headingDeg = bearingDeg(lonB, latB, lonA, latA);
  } else {
    headingDeg = bearingDeg(p0[0], p0[1], p1[0], p1[1]);
  }

  const span = track.spans[idx];
  return {
    chainageM: c,
    lon,
    lat,
    headingDeg,
    spanIndex: idx,
    tunnel: span.tunnel,
    bridge: span.bridge,
    visibility: tunnelVisibilityAt(track, c)
  };
}

export function initialWestboundHeadingDeg(track: PilotTrackJson): number {
  const tokyo = getStationById(track, "tokyo");
  const pStart = sampleTrackAt(track, tokyo.chainageM);
  const pAhead = sampleTrackAt(track, Math.min(track.totalLengthM, tokyo.chainageM + 200));
  return bearingDeg(pStart.lon, pStart.lat, pAhead.lon, pAhead.lat);
}
