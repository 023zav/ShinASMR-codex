/**
 * Camera controller for the 3 pilot modes:
 * - "rear" (1, Дрон сзади): ~150 m behind the train, ~70 m up, exponentially smoothed
 * - "side" (2, Сбоку): ~200 m to the train's right, ~50 m up, smooth tracking
 * - "free" (3, Свободная): Cesium default free orbit/pan/zoom (mouse + mobile touch)
 */

import * as Cesium from "cesium";
import type { CameraMode } from "./clock";
import type { TrackHeightProfile } from "./heights";
import { HEAD_OFFSET_FROM_CENTER_M } from "./train";
import { sampleTrackAt, type PilotTrackJson } from "./track";

const REAR_BACK_M = 150;
const REAR_UP_M = 70;
const SIDE_RIGHT_M = 200;
const SIDE_UP_M = 50;
const SMOOTH_TAU_SEC = 0.65;

export class PilotCameraController {
  private readonly viewer: Cesium.Viewer;
  private readonly track: PilotTrackJson;
  private readonly heights: TrackHeightProfile;
  private mode: CameraMode;
  private currentEye: Cesium.Cartesian3 | null = null;
  private currentTarget: Cesium.Cartesian3 | null = null;
  private needsSnap = true;

  constructor(
    viewer: Cesium.Viewer,
    track: PilotTrackJson,
    heights: TrackHeightProfile,
    initialMode: CameraMode
  ) {
    this.viewer = viewer;
    this.track = track;
    this.heights = heights;
    this.mode = initialMode;
    this.applyControllerInputs();
  }

  getMode(): CameraMode {
    return this.mode;
  }

  setMode(mode: CameraMode, snap = true): void {
    this.mode = mode;
    if (snap && mode !== "free") {
      this.needsSnap = true;
    }
    this.applyControllerInputs();
  }

  requestSnap(): void {
    this.needsSnap = true;
  }

  private applyControllerInputs(): void {
    const ssc = this.viewer.scene.screenSpaceCameraController;
    const isFree = this.mode === "free";
    ssc.enableInputs = isFree;
    ssc.enableRotate = isFree;
    ssc.enableTranslate = isFree;
    ssc.enableZoom = isFree;
    ssc.enableTilt = isFree;
    ssc.enableLook = isFree;
  }

  update(trainCenterChainageM: number, dtSeconds: number): void {
    if (this.mode === "free") {
      // If we started directly in free mode before ever positioning the camera, snap once near the train
      if (this.needsSnap) {
        const { eye, target } = this.computeDesiredPose("rear", trainCenterChainageM);
        this.lookAt(eye, target);
        this.needsSnap = false;
      }
      return;
    }

    const { eye: desiredEye, target: desiredTarget } = this.computeDesiredPose(
      this.mode,
      trainCenterChainageM
    );

    if (this.needsSnap || !this.currentEye || !this.currentTarget) {
      this.currentEye = Cesium.Cartesian3.clone(desiredEye);
      this.currentTarget = Cesium.Cartesian3.clone(desiredTarget);
      this.needsSnap = false;
    } else {
      const clampedDt = Math.max(0.001, Math.min(0.25, dtSeconds));
      const alpha = 1 - Math.exp(-clampedDt / SMOOTH_TAU_SEC);
      Cesium.Cartesian3.lerp(this.currentEye, desiredEye, alpha, this.currentEye);
      Cesium.Cartesian3.lerp(this.currentTarget, desiredTarget, alpha, this.currentTarget);
    }

    this.lookAt(this.currentEye, this.currentTarget);
  }

  private computeDesiredPose(
    mode: "rear" | "side",
    trainCenterChainageM: number
  ): { eye: Cesium.Cartesian3; target: Cesium.Cartesian3 } {
    const headChainage = Math.min(
      this.track.totalLengthM,
      trainCenterChainageM + HEAD_OFFSET_FROM_CENTER_M
    );
    // Focus slightly behind the nose so the lead car and curving consist fill the frame
    const focusChainage = Math.max(0, headChainage - 45);
    const focusSample = sampleTrackAt(this.track, focusChainage);
    const focusHeight = this.heights.getHeightAt(focusChainage);

    const anchorPos = Cesium.Cartesian3.fromDegrees(
      focusSample.lon,
      focusSample.lat,
      focusHeight + 2.5
    );

    // Local ENU basis at the focus point
    const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(anchorPos);
    const bearingRad = (focusSample.headingDeg * Math.PI) / 180;
    // Forward unit vector in ENU (East = sin(bearing), North = cos(bearing))
    const fwdE = Math.sin(bearingRad);
    const fwdN = Math.cos(bearingRad);
    // Right unit vector in ENU (90 deg clockwise from forward: East = cos(bearing), North = -sin(bearing))
    const rightE = Math.cos(bearingRad);
    const rightN = -Math.sin(bearingRad);

    let eyeLocal: Cesium.Cartesian3;
    let targetLocal: Cesium.Cartesian3;

    if (mode === "rear") {
      // ~150 m behind focus (with a subtle 18 m offset to the side so the full train profile reads cleanly), ~70 m up
      eyeLocal = new Cesium.Cartesian3(
        -fwdE * REAR_BACK_M + rightE * 18,
        -fwdN * REAR_BACK_M + rightN * 18,
        REAR_UP_M
      );
      targetLocal = new Cesium.Cartesian3(fwdE * 40, fwdN * 40, 2);
    } else {
      // ~200 m to the train's right, ~50 m up, slightly ahead of focus for dynamic three-quarter framing
      eyeLocal = new Cesium.Cartesian3(
        rightE * SIDE_RIGHT_M + fwdE * 28,
        rightN * SIDE_RIGHT_M + fwdN * 28,
        SIDE_UP_M
      );
      targetLocal = new Cesium.Cartesian3(-fwdE * 15, -fwdN * 15, 2);
    }

    const eye = Cesium.Matrix4.multiplyByPoint(enuToFixed, eyeLocal, new Cesium.Cartesian3());
    const target = Cesium.Matrix4.multiplyByPoint(enuToFixed, targetLocal, new Cesium.Cartesian3());
    return { eye, target };
  }

  private lookAt(eye: Cesium.Cartesian3, target: Cesium.Cartesian3): void {
    const direction = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(target, eye, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    const upSurface = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(eye, new Cesium.Cartesian3());
    const right = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.cross(direction, upSurface, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    const up = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );

    this.viewer.camera.setView({
      destination: eye,
      orientation: {
        direction,
        up
      }
    });
  }
}
