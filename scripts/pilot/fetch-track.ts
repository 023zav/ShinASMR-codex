/**
 * Offline script to fetch the Tokaido Shinkansen westbound (down / 下り) track
 * between Tokyo Station (platforms 14–19) and Shin-Yokohama from OpenStreetMap
 * via Overpass API, and emit public/pilot/track.json.
 *
 * Usage:
 *   npx tsx scripts/pilot/fetch-track.ts
 *   npx tsx scripts/pilot/fetch-track.ts --input /path/to/overpass.json
 */

import fs from "node:fs";
import path from "node:path";

type OverpassPoint = { lat: number; lon: number };
type OverpassWay = {
  type: "way";
  id: number;
  nodes: number[];
  geometry: OverpassPoint[];
  tags?: Record<string, string>;
};
type OverpassResponse = {
  elements: OverpassWay[];
};

export type TrackStation = {
  id: "tokyo" | "shinagawa" | "shin-yokohama";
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

const BBOX = "35.495,139.600,35.695,139.780";
const OVERPASS_QUERY = `[out:json][timeout:60];
(
  way["railway"="rail"]["highspeed"="yes"](${BBOX});
  way["railway"="rail"]["name"="東海道新幹線"](${BBOX});
);
out body geom;`;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter"
];

// Anchor points for selecting the westbound (down / 下り) track endpoints
const TOKYO_NORTH_BUMPER_ANCHOR: [number, number] = [139.76878, 35.68284];
const SHIN_YOKOHAMA_EXIT_ANCHOR: [number, number] = [139.60965, 35.50098];

// Shinkansen platform centers verified against OSM platform ways:
// - Tokyo platforms 14–19 center
// - Shinagawa westbound platforms 23–24 (OSM way 249319603)
// - Shin-Yokohama westbound platforms 3–4 (OSM way 487126683)
const STATION_ANCHORS: Array<{
  id: TrackStation["id"];
  name: string;
  lon: number;
  lat: number;
  platformNote: string;
}> = [
  {
    id: "tokyo",
    name: "Tokyo",
    lon: 139.7681,
    lat: 35.6811,
    platformNote: "Tokaido Shinkansen platforms 14–19 center"
  },
  {
    id: "shinagawa",
    name: "Shinagawa",
    lon: 139.74051,
    lat: 35.62992,
    platformNote: "Tokaido Shinkansen westbound platforms 23–24 (OSM way 249319603)"
  },
  {
    id: "shin-yokohama",
    name: "Shin-Yokohama",
    lon: 139.617595,
    lat: 35.50728,
    platformNote: "Tokaido Shinkansen westbound platforms 3–4 (OSM way 487126683)"
  }
];

// Keep ~390 m past Shin-Yokohama center so a 16-car (400 m) train departing
// Shin-Yokohama remains on the polyline while total length stays within ±3% of 25.5 km.
const RUNOUT_PAST_SHIN_YOKOHAMA_M = 390;

function haversineM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371008.8;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function roundCoord(value: number): number {
  return Math.round(value * 1e7) / 1e7;
}

function roundMetres(value: number): number {
  return Math.round(value * 100) / 100;
}

async function fetchOverpass(): Promise<OverpassResponse> {
  let lastError: unknown;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      console.log(`Querying Overpass: ${endpoint}`);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "ShinASMR-pilot/0.1 (Tokaido Shinkansen track fetch)"
        },
        body: `data=${encodeURIComponent(OVERPASS_QUERY)}`
      });
      if (!response.ok) {
        console.warn(`Overpass ${endpoint} returned HTTP ${response.status}`);
        lastError = new Error(`HTTP ${response.status}`);
        continue;
      }
      const data = (await response.json()) as OverpassResponse;
      if (!Array.isArray(data.elements) || data.elements.length === 0) {
        throw new Error("Overpass returned empty elements");
      }
      return data;
    } catch (error) {
      lastError = error;
      console.warn(`Overpass ${endpoint} failed:`, error);
    }
  }
  throw new Error(`All Overpass endpoints failed: ${String(lastError)}`);
}

type Edge = {
  to: number;
  way: OverpassWay;
  reversed: boolean;
  len: number;
};

function findNearestNode(
  ways: OverpassWay[],
  targetLon: number,
  targetLat: number
): { nodeId: number; distM: number } {
  let bestNode = -1;
  let bestDist = Infinity;
  for (const way of ways) {
    for (let i = 0; i < way.nodes.length; i++) {
      const pt = way.geometry[i];
      if (!pt) continue;
      const d = haversineM(targetLon, targetLat, pt.lon, pt.lat);
      if (d < bestDist) {
        bestDist = d;
        bestNode = way.nodes[i];
      }
    }
  }
  if (bestNode < 0) throw new Error("Failed to locate anchor node in Overpass data");
  return { nodeId: bestNode, distM: bestDist };
}

function projectOntoPolyline(
  points: [number, number][],
  chainageM: number[],
  lon: number,
  lat: number
): { chainageM: number; projectedLon: number; projectedLat: number; distM: number } {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let bestDist = Infinity;
  let bestCh = 0;
  let bestLon = points[0][0];
  let bestLat = points[0][1];

  for (let i = 0; i < points.length - 1; i++) {
    const ax = points[i][0] * cosLat;
    const ay = points[i][1];
    const bx = points[i + 1][0] * cosLat;
    const by = points[i + 1][1];
    const px = lon * cosLat;
    const py = lat;
    const dx = bx - ax;
    const dy = by - ay;
    const denom = dx * dx + dy * dy;
    const t = denom > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / denom)) : 0;
    const projLon = points[i][0] + (points[i + 1][0] - points[i][0]) * t;
    const projLat = points[i][1] + (points[i + 1][1] - points[i][1]) * t;
    const d = haversineM(lon, lat, projLon, projLat);
    if (d < bestDist) {
      bestDist = d;
      bestCh = chainageM[i] + (chainageM[i + 1] - chainageM[i]) * t;
      bestLon = projLon;
      bestLat = projLat;
    }
  }
  return {
    chainageM: bestCh,
    projectedLon: bestLon,
    projectedLat: bestLat,
    distM: bestDist
  };
}

function trimPolylineAtChainage(
  points: [number, number][],
  chainageM: number[],
  spans: TrackSpan[],
  maxChainageM: number
): { points: [number, number][]; chainageM: number[]; spans: TrackSpan[] } {
  const total = chainageM[chainageM.length - 1];
  if (maxChainageM >= total) {
    return { points, chainageM, spans };
  }
  const outPoints: [number, number][] = [points[0]];
  const outChainage: number[] = [chainageM[0]];
  const outSpans: TrackSpan[] = [];

  for (let i = 0; i < spans.length; i++) {
    const c0 = chainageM[i];
    const c1 = chainageM[i + 1];
    if (c1 <= maxChainageM) {
      outPoints.push(points[i + 1]);
      outChainage.push(c1);
      outSpans.push(spans[i]);
    } else if (c0 < maxChainageM) {
      const frac = (maxChainageM - c0) / (c1 - c0);
      const lon = roundCoord(points[i][0] + (points[i + 1][0] - points[i][0]) * frac);
      const lat = roundCoord(points[i][1] + (points[i + 1][1] - points[i][1]) * frac);
      outPoints.push([lon, lat]);
      outChainage.push(roundMetres(maxChainageM));
      outSpans.push(spans[i]);
      break;
    } else {
      break;
    }
  }

  return { points: outPoints, chainageM: outChainage, spans: outSpans };
}

function buildTrack(data: OverpassResponse): PilotTrackJson {
  const mainlineWays = data.elements.filter(
    (w) =>
      w.type === "way" &&
      w.tags?.name === "東海道新幹線" &&
      !w.tags?.service &&
      Array.isArray(w.geometry) &&
      w.geometry.length >= 2
  );

  if (mainlineWays.length === 0) {
    throw new Error("No mainline Tokaido Shinkansen ways found in Overpass response");
  }

  const adj = new Map<number, Edge[]>();
  const addEdge = (from: number, edge: Edge) => {
    const list = adj.get(from) ?? [];
    list.push(edge);
    adj.set(from, list);
  };

  for (const way of mainlineWays) {
    let len = 0;
    for (let i = 1; i < way.geometry.length; i++) {
      len += haversineM(
        way.geometry[i - 1].lon,
        way.geometry[i - 1].lat,
        way.geometry[i].lon,
        way.geometry[i].lat
      );
    }
    const startNode = way.nodes[0];
    const endNode = way.nodes[way.nodes.length - 1];
    addEdge(startNode, { to: endNode, way, reversed: false, len });
    if (way.tags?.oneway !== "yes") {
      addEdge(endNode, { to: startNode, way, reversed: true, len: len * 1.001 });
    }
  }

  const startAnchor = findNearestNode(
    mainlineWays,
    TOKYO_NORTH_BUMPER_ANCHOR[0],
    TOKYO_NORTH_BUMPER_ANCHOR[1]
  );
  const endAnchor = findNearestNode(
    mainlineWays,
    SHIN_YOKOHAMA_EXIT_ANCHOR[0],
    SHIN_YOKOHAMA_EXIT_ANCHOR[1]
  );

  console.log(
    `Anchor nodes: Tokyo start=${startAnchor.nodeId} (${startAnchor.distM.toFixed(1)}m), Shin-Yokohama exit=${endAnchor.nodeId} (${endAnchor.distM.toFixed(1)}m)`
  );

  // Dijkstra shortest directed westbound path
  const dist = new Map<number, number>([[startAnchor.nodeId, 0]]);
  const prev = new Map<number, { from: number; edge: Edge }>();
  const visited = new Set<number>();

  while (true) {
    let u: number | null = null;
    let best = Infinity;
    for (const [node, d] of dist) {
      if (!visited.has(node) && d < best) {
        best = d;
        u = node;
      }
    }
    if (u === null || u === endAnchor.nodeId) break;
    visited.add(u);
    for (const edge of adj.get(u) ?? []) {
      const nextDist = best + edge.len;
      if (nextDist < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nextDist);
        prev.set(edge.to, { from: u, edge });
      }
    }
  }

  if (!prev.has(endAnchor.nodeId)) {
    throw new Error("Could not find a continuous westbound OSM path from Tokyo to Shin-Yokohama");
  }

  const pathEdges: Edge[] = [];
  let cursor = endAnchor.nodeId;
  while (cursor !== startAnchor.nodeId) {
    const step = prev.get(cursor)!;
    pathEdges.push(step.edge);
    cursor = step.from;
  }
  pathEdges.reverse();

  const rawPoints: [number, number][] = [];
  const rawSpans: TrackSpan[] = [];

  for (const edge of pathEdges) {
    const geom = edge.reversed ? [...edge.way.geometry].reverse() : edge.way.geometry;
    const tunnel = Boolean(edge.way.tags?.tunnel && edge.way.tags.tunnel !== "no");
    const bridge = Boolean(edge.way.tags?.bridge && edge.way.tags.bridge !== "no");
    for (let i = 0; i < geom.length; i++) {
      if (rawPoints.length > 0 && i === 0) continue;
      const lon = roundCoord(geom[i].lon);
      const lat = roundCoord(geom[i].lat);
      const prevPt = rawPoints[rawPoints.length - 1];
      if (prevPt && haversineM(prevPt[0], prevPt[1], lon, lat) < 0.05) {
        continue;
      }
      rawPoints.push([lon, lat]);
      if (rawPoints.length > 1) {
        rawSpans.push({ tunnel, bridge, wayId: edge.way.id });
      }
    }
  }

  const rawChainage: number[] = [0];
  for (let i = 1; i < rawPoints.length; i++) {
    const seg = haversineM(
      rawPoints[i - 1][0],
      rawPoints[i - 1][1],
      rawPoints[i][0],
      rawPoints[i][1]
    );
    rawChainage.push(roundMetres(rawChainage[i - 1] + seg));
  }

  const projectedStations: TrackStation[] = STATION_ANCHORS.map((station) => {
    const proj = projectOntoPolyline(rawPoints, rawChainage, station.lon, station.lat);
    if (proj.distM > 50) {
      console.warn(
        `Warning: station ${station.name} projection is ${proj.distM.toFixed(1)} m from track`
      );
    }
    return {
      id: station.id,
      name: station.name,
      lon: station.lon,
      lat: station.lat,
      projectedLon: roundCoord(proj.projectedLon),
      projectedLat: roundCoord(proj.projectedLat),
      chainageM: roundMetres(proj.chainageM),
      platformNote: station.platformNote
    };
  });

  const tokyoStation = projectedStations[0];
  const shinYokohamaStation = projectedStations[2];
  const trimTargetM = shinYokohamaStation.chainageM + RUNOUT_PAST_SHIN_YOKOHAMA_M;

  const trimmed = trimPolylineAtChainage(rawPoints, rawChainage, rawSpans, trimTargetM);

  const osmWayIds: number[] = [];
  const seenWays = new Set<number>();
  for (const span of trimmed.spans) {
    if (!seenWays.has(span.wayId)) {
      seenWays.add(span.wayId);
      osmWayIds.push(span.wayId);
    }
  }

  const totalLengthM = trimmed.chainageM[trimmed.chainageM.length - 1];
  const tokyoToShinYokohamaM = roundMetres(
    shinYokohamaStation.chainageM - tokyoStation.chainageM
  );

  return {
    line: "Tokaido Shinkansen",
    direction: "westbound",
    trackBasis: "Westbound (down / 下り) mainline track assembled from directed OSM ways",
    fetchedAt: new Date().toISOString().slice(0, 10),
    licence: "© OpenStreetMap contributors, ODbL",
    source: "Overpass API (OpenStreetMap)",
    totalLengthM,
    tokyoToShinYokohamaM,
    osmWayIds,
    stations: projectedStations,
    points: trimmed.points,
    chainageM: trimmed.chainageM,
    spans: trimmed.spans
  };
}

async function main() {
  const args = process.argv.slice(2);
  const inputIdx = args.indexOf("--input");
  const inputFile = inputIdx >= 0 ? args[inputIdx + 1] : null;

  const rawData: OverpassResponse = inputFile
    ? (JSON.parse(fs.readFileSync(inputFile, "utf8")) as OverpassResponse)
    : await fetchOverpass();

  const track = buildTrack(rawData);
  const outputPath = path.resolve(process.cwd(), "public/pilot/track.json");
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(track, null, 2)}\n`, "utf8");

  console.log(`Wrote ${outputPath}`);
  console.log(
    `Points: ${track.points.length}, Ways: ${track.osmWayIds.length}, Total: ${track.totalLengthM} m, Tokyo→Shin-Yokohama: ${track.tokyoToShinYokohamaM} m`
  );
  for (const s of track.stations) {
    console.log(`  ${s.name}: chainage ${s.chainageM} m (${s.projectedLat}, ${s.projectedLon})`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
