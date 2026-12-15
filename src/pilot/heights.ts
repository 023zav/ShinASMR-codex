/**
 * In-memory track elevation sampler using Cesium's scene.sampleHeightMostDetailed.
 * Never persists sampled heights to disk, localStorage, or repo (Google 3D Tiles terms).
 */

import * as Cesium from "cesium";
import { sampleTrackAt, type PilotTrackJson } from "./track";

const SAMPLE_STEP_M = 25;
// WGS84 ellipsoidal height bounds in Tokyo–Yokohama (geoid undulation is ~+36.7 m)
const MIN_VALID_HEIGHT_M = 10;
const MAX_VALID_HEIGHT_M = 180;
// Max physical railway grade clamp (~2.5% -> 0.625 m per 25 m)
const MAX_STEP_DELTA_M = 0.75;
// Slight vertical clearance so car underframe sits cleanly atop track surface
const RAIL_TOP_OFFSET_M = 0.15;

export class TrackHeightProfile {
  private readonly track: PilotTrackJson;
  private readonly sampleCount: number;
  private readonly rawHeights: Float64Array;
  private readonly hasSample: Uint8Array;
  private readonly smoothHeights: Float64Array;
  private readonly fallbackMode: boolean;
  private sampling = false;
  private validSamplesCount = 0;

  constructor(track: PilotTrackJson, has3DTiles: boolean) {
    this.track = track;
    this.fallbackMode = !has3DTiles;
    this.sampleCount = Math.ceil(track.totalLengthM / SAMPLE_STEP_M) + 1;
    this.rawHeights = new Float64Array(this.sampleCount);
    this.hasSample = new Uint8Array(this.sampleCount);
    this.smoothHeights = new Float64Array(this.sampleCount);

    // Default baseline before 3D tiles are sampled
    for (let i = 0; i < this.sampleCount; i++) {
      const c = Math.min(track.totalLengthM, i * SAMPLE_STEP_M);
      if (this.fallbackMode) {
        const s = sampleTrackAt(track, c);
        this.smoothHeights[i] = s.bridge ? 8 : 0.5;
      } else {
        // Approximate Tokyo-Yokohama WGS84 ellipsoidal viaduct height until sampled
        this.smoothHeights[i] = 48;
      }
    }
  }

  get sampledCount(): number {
    return this.validSamplesCount;
  }

  get totalPoints(): number {
    return this.sampleCount;
  }

  getHeightAt(chainageM: number): number {
    const clamped = Math.max(0, Math.min(this.track.totalLengthM, chainageM));
    const exactIdx = clamped / SAMPLE_STEP_M;
    const i0 = Math.max(0, Math.min(this.sampleCount - 1, Math.floor(exactIdx)));
    const i1 = Math.min(this.sampleCount - 1, i0 + 1);
    const frac = exactIdx - i0;
    return this.smoothHeights[i0] + (this.smoothHeights[i1] - this.smoothHeights[i0]) * frac;
  }

  /**
   * Samples the entire corridor every ~25 m in memory (batched to avoid blocking frames).
   */
  async sampleCorridor(scene: Cesium.Scene, excludeObjects: object[]): Promise<void> {
    if (this.fallbackMode || this.sampling) return;
    this.sampling = true;
    try {
      const batchSize = 96;
      for (let start = 0; start < this.sampleCount; start += batchSize) {
        if (scene.isDestroyed()) return;
        const end = Math.min(this.sampleCount, start + batchSize);
        await this.sampleIndexRange(scene, start, end, excludeObjects);
      }
      this.rebuildSmoothProfile();
    } finally {
      this.sampling = false;
    }
  }

  /**
   * Refines heights in a local window around the train as high-LOD tiles stream in.
   */
  async sampleWindow(
    scene: Cesium.Scene,
    centerChainageM: number,
    radiusM: number,
    excludeObjects: object[]
  ): Promise<void> {
    if (this.fallbackMode || this.sampling) return;
    this.sampling = true;
    try {
      const minIdx = Math.max(0, Math.floor((centerChainageM - radiusM) / SAMPLE_STEP_M));
      const maxIdx = Math.min(
        this.sampleCount,
        Math.ceil((centerChainageM + radiusM) / SAMPLE_STEP_M) + 1
      );
      await this.sampleIndexRange(scene, minIdx, maxIdx, excludeObjects);
      this.rebuildSmoothProfile();
    } finally {
      this.sampling = false;
    }
  }

  private async sampleIndexRange(
    scene: Cesium.Scene,
    startIdx: number,
    endIdx: number,
    excludeObjects: object[]
  ): Promise<void> {
    const indices: number[] = [];
    const cartographics: Cesium.Cartographic[] = [];

    for (let i = startIdx; i < endIdx; i++) {
      const c = Math.min(this.track.totalLengthM, i * SAMPLE_STEP_M);
      const sample = sampleTrackAt(this.track, c);
      // Do not sample ground/hilltop over tunnels
      if (sample.tunnel) continue;
      indices.push(i);
      cartographics.push(Cesium.Cartographic.fromDegrees(sample.lon, sample.lat, 0));
    }
    if (cartographics.length === 0) return;

    try {
      const results = await scene.sampleHeightMostDetailed(cartographics, excludeObjects);
      for (let k = 0; k < results.length; k++) {
        const res = results[k];
        if (!res || !Number.isFinite(res.height)) continue;
        if (res.height < MIN_VALID_HEIGHT_M || res.height > MAX_VALID_HEIGHT_M) continue;
        const idx = indices[k];
        if (!this.hasSample[idx]) {
          this.validSamplesCount += 1;
        }
        this.hasSample[idx] = 1;
        this.rawHeights[idx] = res.height + RAIL_TOP_OFFSET_M;
      }
    } catch {
      // Scene may not have tiles loaded yet at this position; retry on next refinement pass
    }
  }

  private rebuildSmoothProfile(): void {
    const validIndices: number[] = [];
    for (let i = 0; i < this.sampleCount; i++) {
      if (this.hasSample[i]) validIndices.push(i);
    }
    if (validIndices.length === 0) return;

    // 1. Sliding 7-point lower-median (40th percentile) over valid samples to reject
    // overhead station canopies, pedestrian footbridges, and catenary gantry spikes
    const filtered = new Float64Array(validIndices.length);
    const halfWin = 3;
    for (let k = 0; k < validIndices.length; k++) {
      const windowVals: number[] = [];
      const from = Math.max(0, k - halfWin);
      const to = Math.min(validIndices.length - 1, k + halfWin);
      for (let j = from; j <= to; j++) {
        if (Math.abs(validIndices[j] - validIndices[k]) <= 10) {
          windowVals.push(this.rawHeights[validIndices[j]]);
        }
      }
      windowVals.sort((a, b) => a - b);
      const pick = Math.floor((windowVals.length - 1) * 0.4);
      filtered[k] = windowVals[pick];
    }

    // 2. Linearly interpolate across unsampled gaps (tunnels / unloaded distant tiles)
    const filled = new Float64Array(this.sampleCount);
    const firstIdx = validIndices[0];
    const lastIdx = validIndices[validIndices.length - 1];
    for (let i = 0; i <= firstIdx; i++) filled[i] = filtered[0];
    for (let i = lastIdx; i < this.sampleCount; i++) filled[i] = filtered[validIndices.length - 1];

    for (let k = 0; k < validIndices.length - 1; k++) {
      const i0 = validIndices[k];
      const i1 = validIndices[k + 1];
      const h0 = filtered[k];
      const h1 = filtered[k + 1];
      for (let i = i0; i <= i1; i++) {
        const t = i1 > i0 ? (i - i0) / (i1 - i0) : 0;
        filled[i] = h0 + (h1 - h0) * t;
      }
    }

    // 3. Bidirectional grade clamp so the track never jumps vertically faster than railway geometry
    const clamped = new Float64Array(filled);
    for (let i = 1; i < this.sampleCount; i++) {
      const diff = clamped[i] - clamped[i - 1];
      if (diff > MAX_STEP_DELTA_M) clamped[i] = clamped[i - 1] + MAX_STEP_DELTA_M;
      else if (diff < -MAX_STEP_DELTA_M) clamped[i] = clamped[i - 1] - MAX_STEP_DELTA_M;
    }
    for (let i = this.sampleCount - 2; i >= 0; i--) {
      const diff = clamped[i] - clamped[i + 1];
      if (diff > MAX_STEP_DELTA_M) clamped[i] = clamped[i + 1] + MAX_STEP_DELTA_M;
      else if (diff < -MAX_STEP_DELTA_M) clamped[i] = clamped[i + 1] - MAX_STEP_DELTA_M;
    }

    // 4. Gentle 3-pass binomial smoothing
    let src = clamped;
    let dst = new Float64Array(this.sampleCount);
    for (let pass = 0; pass < 3; pass++) {
      dst[0] = src[0];
      dst[this.sampleCount - 1] = src[this.sampleCount - 1];
      for (let i = 1; i < this.sampleCount - 1; i++) {
        dst[i] = 0.25 * src[i - 1] + 0.5 * src[i] + 0.25 * src[i + 1];
      }
      const tmp = src;
      src = dst;
      dst = tmp;
    }

    this.smoothHeights.set(src);
  }
}
