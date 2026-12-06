/**
 * 16-car Shinkansen consist renderer in CesiumJS.
 * Each car is placed at `headChainage - n * 25 m`, aligned to the local track tangent
 * and viaduct grade so cars articulate cleanly around curves and slopes, and fade out
 * cleanly inside OSM tunnel spans.
 */

import * as Cesium from "cesium";
import { createShinkansenCarGlbs } from "./train-glb";
import { sampleTrackAt, type PilotTrackJson } from "./track";
import type { TrackHeightProfile } from "./heights";

export const CAR_COUNT = 16;
export const CAR_PITCH_M = 25;
const BOGIE_HALF_SPAN_M = 9;
// Train center is midway between car 0 and car 15 -> car 0 center is +187.5 m ahead of train center
export const HEAD_OFFSET_FROM_CENTER_M = ((CAR_COUNT - 1) * CAR_PITCH_M) / 2;

export type TrainLeadPose = {
  position: Cesium.Cartesian3;
  headingRad: number;
  pitchRad: number;
  heightM: number;
  lon: number;
  lat: number;
  headChainageM: number;
};

export class PilotTrain {
  private readonly scene: Cesium.Scene;
  private readonly track: PilotTrackJson;
  private readonly heights: TrackHeightProfile;
  private readonly cars: Cesium.Model[] = [];
  private ready = false;

  constructor(scene: Cesium.Scene, track: PilotTrackJson, heights: TrackHeightProfile) {
    this.scene = scene;
    this.track = track;
    this.heights = heights;
  }

  get primitives(): object[] {
    return this.cars;
  }

  async init(): Promise<void> {
    const glbs = createShinkansenCarGlbs();
    const promises: Promise<Cesium.Model>[] = [];

    for (let n = 0; n < CAR_COUNT; n++) {
      const uri =
        n === 0
          ? glbs.leadDataUri
          : n === CAR_COUNT - 1
            ? glbs.tailDataUri
            : glbs.middleDataUri;

      promises.push(
        Cesium.Model.fromGltfAsync({
          url: uri,
          upAxis: Cesium.Axis.Z,
          forwardAxis: Cesium.Axis.X,
          allowPicking: false,
          shadows: Cesium.ShadowMode.ENABLED,
          colorBlendMode: Cesium.ColorBlendMode.MIX,
          colorBlendAmount: 0
        })
      );
    }

    const models = await Promise.all(promises);
    if (this.scene.isDestroyed()) return;

    for (const model of models) {
      this.scene.primitives.add(model);
      this.cars.push(model);
    }
    this.ready = true;
  }

  update(trainCenterChainageM: number, visible: boolean): TrainLeadPose {
    const headChainageM = trainCenterChainageM + HEAD_OFFSET_FROM_CENTER_M;

    const leadPose = this.computeCarPose(headChainageM);

    if (!this.ready) {
      return leadPose;
    }

    for (let n = 0; n < this.cars.length; n++) {
      const car = this.cars[n];
      const carChainage = headChainageM - n * CAR_PITCH_M;
      const sample = sampleTrackAt(this.track, carChainage);
      const alpha = visible ? sample.visibility : 0;

      if (alpha <= 0.03) {
        car.show = false;
        continue;
      }

      car.show = true;
      car.color = Cesium.Color.WHITE.withAlpha(alpha);
      const pose = n === 0 ? leadPose : this.computeCarPose(carChainage);
      // Cesium HeadingPitchRoll: heading = bearing - 90 deg makes local +X point along bearing
      const hpr = new Cesium.HeadingPitchRoll(
        pose.headingRad - Math.PI / 2,
        pose.pitchRad,
        0
      );
      car.modelMatrix = Cesium.Transforms.headingPitchRollToFixedFrame(pose.position, hpr);
    }

    return leadPose;
  }

  private computeCarPose(chainageM: number): TrainLeadPose {
    const clamped = Math.max(0, Math.min(this.track.totalLengthM, chainageM));
    const frontC = Math.min(this.track.totalLengthM, clamped + BOGIE_HALF_SPAN_M);
    const rearC = Math.max(0, clamped - BOGIE_HALF_SPAN_M);

    const centerSample = sampleTrackAt(this.track, clamped);
    const frontSample = sampleTrackAt(this.track, frontC);
    const rearSample = sampleTrackAt(this.track, rearC);

    const centerH = this.heights.getHeightAt(clamped);
    const frontH = this.heights.getHeightAt(frontC);
    const rearH = this.heights.getHeightAt(rearC);

    const spanM = Math.max(1, frontC - rearC);
    const pitchRad = Math.atan2(frontH - rearH, spanM);

    // Use bogie-to-bogie chord for exact curve tangent
    const pRear = Cesium.Cartesian3.fromDegrees(rearSample.lon, rearSample.lat, rearH);
    const pFront = Cesium.Cartesian3.fromDegrees(frontSample.lon, frontSample.lat, frontH);
    const centerPos = Cesium.Cartesian3.fromDegrees(centerSample.lon, centerSample.lat, centerH);

    const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(centerPos);
    const fixedToEnu = Cesium.Matrix4.inverseTransformation(enuToFixed, new Cesium.Matrix4());
    const deltaFixed = Cesium.Cartesian3.subtract(pFront, pRear, new Cesium.Cartesian3());
    const deltaEnu = Cesium.Matrix4.multiplyByPointAsVector(
      fixedToEnu,
      deltaFixed,
      new Cesium.Cartesian3()
    );

    // Bearing in radians: 0 = North (+Y), PI/2 = East (+X), PI = South (-Y)
    const headingRad = Math.atan2(deltaEnu.x, deltaEnu.y);

    return {
      position: centerPos,
      headingRad,
      pitchRad,
      heightM: centerH,
      lon: centerSample.lon,
      lat: centerSample.lat,
      headChainageM: clamped
    };
  }
}
