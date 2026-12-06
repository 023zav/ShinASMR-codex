import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getStationById,
  initialWestboundHeadingDeg,
  sampleTrackAt,
  type PilotTrackJson
} from "../../src/pilot/track";

const trackPath = path.resolve(process.cwd(), "public/pilot/track.json");
const track = JSON.parse(fs.readFileSync(trackPath, "utf8")) as PilotTrackJson;

describe("pilot OSM track (Tokyo → Shinagawa → Shin-Yokohama)", () => {
  it("has Tokyo→Shin-Yokohama track length within ±3% of 25.5 km (real track km, not 28.8 km fare distance)", () => {
    const tokyo = getStationById(track, "tokyo");
    const shinYokohama = getStationById(track, "shin-yokohama");
    const segmentDistM = shinYokohama.chainageM - tokyo.chainageM;

    const targetM = 25_500;
    expect(segmentDistM).toBeGreaterThanOrEqual(targetM * 0.97);
    expect(segmentDistM).toBeLessThanOrEqual(targetM * 1.03);

    // Full polyline length should also stay within ±3% of 25.5 km
    expect(track.totalLengthM).toBeGreaterThanOrEqual(targetM * 0.97);
    expect(track.totalLengthM).toBeLessThanOrEqual(targetM * 1.03);
  });

  it("has strictly increasing chainage and matching array lengths", () => {
    expect(track.points.length).toBeGreaterThan(50);
    expect(track.chainageM.length).toBe(track.points.length);
    expect(track.spans.length).toBe(track.points.length - 1);

    for (let i = 1; i < track.chainageM.length; i++) {
      expect(track.chainageM[i]).toBeGreaterThan(track.chainageM[i - 1]);
    }
  });

  it("orders stations Tokyo < Shinagawa < Shin-Yokohama", () => {
    const tokyo = getStationById(track, "tokyo");
    const shinagawa = getStationById(track, "shinagawa");
    const shinYokohama = getStationById(track, "shin-yokohama");

    expect(tokyo.chainageM).toBeLessThan(shinagawa.chainageM);
    expect(shinagawa.chainageM).toBeLessThan(shinYokohama.chainageM);
    // Tokyo -> Shinagawa real track distance is ~6.6-6.8 km
    expect(shinagawa.chainageM - tokyo.chainageM).toBeGreaterThan(6_000);
    expect(shinagawa.chainageM - tokyo.chainageM).toBeLessThan(7_400);
  });

  it("has initial westbound heading from Tokyo roughly south (150°–220°)", () => {
    const heading = initialWestboundHeadingDeg(track);
    expect(heading).toBeGreaterThanOrEqual(150);
    expect(heading).toBeLessThanOrEqual(220);
  });

  it("includes OSM attribution metadata, way IDs, and tunnel/bridge spans", () => {
    expect(track.licence).toContain("OpenStreetMap");
    expect(track.licence).toContain("ODbL");
    expect(track.osmWayIds.length).toBeGreaterThan(10);
    expect(track.spans.some((s) => s.bridge)).toBe(true);
    expect(track.spans.some((s) => s.tunnel)).toBe(true);
  });

  it("samples coordinates smoothly along the corridor", () => {
    const tokyo = getStationById(track, "tokyo");
    const sample = sampleTrackAt(track, tokyo.chainageM);
    expect(sample.lon).toBeCloseTo(tokyo.projectedLon, 4);
    expect(sample.lat).toBeCloseTo(tokyo.projectedLat, 4);
    expect(sample.headingDeg).toBeGreaterThanOrEqual(150);
    expect(sample.headingDeg).toBeLessThanOrEqual(220);
  });
});
