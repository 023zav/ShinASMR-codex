import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOTION_CONFIG,
  PILOT_TIMETABLE,
  parseJstTimeToSeconds,
  positionAt
} from "../../src/pilot/motion";
import { getStationById, type PilotTrackJson } from "../../src/pilot/track";
import { resolveInitialPilotParams } from "../../src/pilot/clock";

const trackPath = path.resolve(process.cwd(), "public/pilot/track.json");
const track = JSON.parse(fs.readFileSync(trackPath, "utf8")) as PilotTrackJson;

describe("pilot motion model", () => {
  it("contains all 9 morning westbound trains departing Tokyo from the Mac timetable", () => {
    expect(PILOT_TIMETABLE.trains.length).toBe(9);
    expect(PILOT_TIMETABLE.direction).toBe("westbound");
    expect(PILOT_TIMETABLE.source).toContain("jr-central.co.jp");
    expect(PILOT_TIMETABLE.trains.map((t) => t.name)).toEqual([
      "Nozomi 1",
      "Nozomi 3",
      "Hikari 631",
      "Nozomi 5",
      "Nozomi 7",
      "Kodama 803",
      "Nozomi 233",
      "Hikari 701",
      "Nozomi 9"
    ]);
  });

  it("at every published departure, is at that station ±20 m with dwell → moving within 2 s", () => {
    for (const train of PILOT_TIMETABLE.trains) {
      for (const stop of train.stops) {
        const depS = parseJstTimeToSeconds(stop.departure);
        const station = getStationById(track, stop.stationId);

        const justBefore = positionAt(train.id, depS - 1, { track });
        const atDep = positionAt(train.id, depS, { track });
        const justAfter = positionAt(train.id, depS + 1, { track });

        expect(justBefore.state).toBe("dwell");
        expect(justBefore.speedMps).toBe(0);
        expect(Math.abs(justBefore.chainage - station.chainageM)).toBeLessThanOrEqual(20);

        expect(atDep.state).toBe("moving");
        expect(Math.abs(atDep.chainage - station.chainageM)).toBeLessThanOrEqual(20);

        expect(justAfter.state).toBe("moving");
        expect(Math.abs(justAfter.chainage - station.chainageM)).toBeLessThanOrEqual(20);
        expect(justAfter.speedMps).toBeGreaterThan(0);
      }
    }
  });

  it("never exceeds per-segment speed cap, stays at 0 speed during dwell, never moves backwards, and arrives no later than next departure", () => {
    const tokyoCh = getStationById(track, "tokyo").chainageM;
    const shinagawaCh = getStationById(track, "shinagawa").chainageM;
    const shinYokoCh = getStationById(track, "shin-yokohama").chainageM;

    const seg1CapMps = DEFAULT_MOTION_CONFIG.segmentCapsKmh.tokyoToShinagawaKmh / 3.6;
    const seg2CapMps = DEFAULT_MOTION_CONFIG.segmentCapsKmh.shinagawaToShinYokohamaKmh / 3.6;

    for (const train of PILOT_TIMETABLE.trains) {
      const tokyoDepS = parseJstTimeToSeconds(train.stops[0].departure);
      const shinagawaDepS = parseJstTimeToSeconds(train.stops[1].departure);
      const shinYokoDepS = parseJstTimeToSeconds(train.stops[2].departure);

      let prevChainage = -Infinity;
      for (let t = tokyoDepS - 700; t <= shinYokoDepS + 15; t += 2) {
        const p = positionAt(train.id, t, { track });

        // Monotonic non-decreasing chainage across active run
        if (p.state !== "after") {
          expect(p.chainage).toBeGreaterThanOrEqual(prevChainage - 1e-6);
          prevChainage = p.chainage;
        }

        if (p.state === "dwell" || p.state === "before" || p.state === "after") {
          expect(p.speedMps).toBe(0);
        }

        if (p.chainage < shinagawaCh - 1) {
          expect(p.speedMps).toBeLessThanOrEqual(seg1CapMps + 1e-6);
        } else {
          expect(p.speedMps).toBeLessThanOrEqual(seg2CapMps + 1e-6);
        }
      }

      // Illustrative wait at Tokyo starts 10 min before departure
      const beforeWait = positionAt(train.id, tokyoDepS - 601, { track });
      expect(beforeWait.state).toBe("before");
      const inWait = positionAt(train.id, tokyoDepS - 600, { track });
      expect(inWait.state).toBe("dwell");
      expect(inWait.dwellIllustrative).toBe(true);
      expect(inWait.chainage).toBeCloseTo(tokyoCh, 2);

      // Arrived at Shinagawa no later than Shinagawa departure
      const atShinagawa = positionAt(train.id, shinagawaDepS - 1, { track });
      expect(atShinagawa.state).toBe("dwell");
      expect(atShinagawa.chainage).toBeCloseTo(shinagawaCh, 1);

      // Arrived at Shin-Yokohama no later than Shin-Yokohama departure
      const atShinYoko = positionAt(train.id, shinYokoDepS - 1, { track });
      expect(atShinYoko.state).toBe("dwell");
      expect(atShinYoko.chainage).toBeCloseTo(shinYokoCh, 1);
    }
  });

  it("logs and stretches when a restrictive segment speed cap makes scheduled time impossible, never exceeding the cap", () => {
    const warnings: string[] = [];
    const lowCapKmh = 40;
    const lowCapMps = lowCapKmh / 3.6;
    const shinagawaCh = getStationById(track, "shinagawa").chainageM;

    const tokyoDepS = parseJstTimeToSeconds("06:00");
    const scheduledShinagawaArrS = parseJstTimeToSeconds("06:06");

    // At scheduled arrival time (06:06), train has not yet reached Shinagawa because it was stretched
    const atScheduledArr = positionAt("Nozomi 1", scheduledShinagawaArrS, {
      track,
      config: {
        segmentCapsKmh: { tokyoToShinagawaKmh: lowCapKmh },
        onStretchWarning: (msg) => warnings.push(msg)
      }
    });
    expect(atScheduledArr.state).toBe("moving");
    expect(atScheduledArr.chainage).toBeLessThan(shinagawaCh);

    for (let t = tokyoDepS; t <= tokyoDepS + 900; t += 10) {
      const p = positionAt("Nozomi 1", t, {
        track,
        config: {
          segmentCapsKmh: { tokyoToShinagawaKmh: lowCapKmh },
          onStretchWarning: (msg) => warnings.push(msg)
        }
      });
      if (p.chainage < shinagawaCh - 1) {
        expect(p.speedMps).toBeLessThanOrEqual(lowCapMps + 1e-6);
      }
    }
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain("stretched");
  });

  it("resolves URL parameters (?t=, ?train=, ?cam=, ?debug) and replay fallback outside morning hours", () => {
    const explicit = resolveInitialPilotParams("?t=06:00:30&train=Nozomi%201&cam=side&debug");
    expect(explicit.jstSeconds).toBe(parseJstTimeToSeconds("06:00:30"));
    expect(explicit.trainId).toBe("nozomi-1");
    expect(explicit.camera).toBe("side");
    expect(explicit.debug).toBe(true);
    expect(explicit.isReplayFallback).toBe(false);

    // 14:00 JST (05:00 UTC) has no morning pilot trains -> replay from 05:55 JST
    const afternoonUtc = new Date("2026-03-14T05:00:00Z");
    const fallback = resolveInitialPilotParams("", afternoonUtc);
    expect(fallback.isReplayFallback).toBe(true);
    expect(fallback.jstSeconds).toBe(parseJstTimeToSeconds("05:55:00"));
    expect(fallback.speed).toBe(1);

    // 06:07 JST (21:07 UTC previous day) -> live active Nozomi 1
    const morningUtc = new Date("2026-03-13T21:07:00Z");
    const live = resolveInitialPilotParams("", morningUtc);
    expect(live.isLiveNow).toBe(true);
    expect(live.isReplayFallback).toBe(false);
    expect(live.trainId).toBe("nozomi-1");
  });
});
