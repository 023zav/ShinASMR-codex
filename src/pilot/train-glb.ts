/**
 * Procedural in-memory binary glTF 2.0 (GLB) generator for a 16-car Shinkansen consist.
 * No logos, text, or brand marks — clean white body, blue side stripe, dark window band,
 * light grey roof, dark bogie skirt, and tapered aerodynamic end noses.
 *
 * Coordinate convention: Z-up, +X forward (matches Cesium Model with upAxis=Z, forwardAxis=X).
 * Origin (0, 0, 0) is at bottom-center (rail top) of the 25 m car slot.
 */

type RGB = [number, number, number];

type MeshBuilder = {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
};

const COLOR_WHITE: RGB = [0.95, 0.96, 0.98];
const COLOR_BLUE: RGB = [0.06, 0.28, 0.62];
const COLOR_BLUE_LIGHT: RGB = [0.09, 0.38, 0.76];
const COLOR_WINDOW: RGB = [0.09, 0.13, 0.2];
const COLOR_ROOF: RGB = [0.76, 0.79, 0.83];
const COLOR_SKIRT: RGB = [0.22, 0.24, 0.28];
const COLOR_GANGWAY: RGB = [0.16, 0.17, 0.2];

function createBuilder(): MeshBuilder {
  return { positions: [], normals: [], colors: [], indices: [] };
}

function pushQuad(
  b: MeshBuilder,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  color: RGB
): void {
  const ux = p1[0] - p0[0];
  const uy = p1[1] - p0[1];
  const uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0];
  const vy = p2[1] - p0[1];
  const vz = p2[2] - p0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = b.positions.length / 3;
  const pts = [p0, p1, p2, p3];
  for (const p of pts) {
    b.positions.push(p[0], p[1], p[2]);
    b.normals.push(nx, ny, nz);
    b.colors.push(color[0], color[1], color[2]);
  }
  b.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushBox(
  b: MeshBuilder,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  color: RGB
): void {
  // +X front
  pushQuad(b, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], color);
  // -X back
  pushQuad(b, [x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], color);
  // +Y left
  pushQuad(b, [x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], color);
  // -Y right
  pushQuad(b, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color);
  // +Z top
  pushQuad(b, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color);
  // -Z bottom
  pushQuad(b, [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0], color);
}

type Slice = {
  x: number;
  halfW: number;
  zBottom: number;
  zTop: number;
  zShoulder: number;
  roofHalfW: number;
};

/**
 * Lofts a closed multi-band fuselage between consecutive X slices, coloring each
 * vertical band cleanly (skirt -> lower white -> blue stripes -> windows -> upper white -> roof).
 */
function loftFuselage(b: MeshBuilder, slices: Slice[], includeWindows: boolean): void {
  // Profile ring from bottom-right around top to bottom-left (10 ring stations)
  const sampleRing = (s: Slice): Array<{ y: number; z: number; bandColor: RGB }> => {
    const h = s.zTop - s.zBottom;
    const zSkirt = s.zBottom + h * 0.21;
    const zStripeLow0 = s.zBottom + h * 0.27;
    const zStripeLow1 = s.zBottom + h * 0.34;
    const zStripeMain0 = s.zBottom + h * 0.38;
    const zStripeMain1 = s.zBottom + h * 0.49;
    const zWin0 = s.zBottom + h * 0.53;
    const zWin1 = s.zBottom + h * 0.71;
    const zShoulder = s.zShoulder;
    const w = s.halfW;
    const rw = s.roofHalfW;

    const winCol = includeWindows ? COLOR_WINDOW : COLOR_WHITE;

    // Ordered CCW when viewed from +X so outward normals point cleanly outside
    return [
      { y: -w * 0.9, z: s.zBottom, bandColor: COLOR_SKIRT },
      { y: -w, z: zSkirt, bandColor: COLOR_WHITE },
      { y: -w, z: zStripeLow0, bandColor: COLOR_BLUE_LIGHT },
      { y: -w, z: zStripeLow1, bandColor: COLOR_WHITE },
      { y: -w, z: zStripeMain0, bandColor: COLOR_BLUE },
      { y: -w, z: zStripeMain1, bandColor: COLOR_WHITE },
      { y: -w * 0.99, z: zWin0, bandColor: winCol },
      { y: -w * 0.96, z: zWin1, bandColor: COLOR_WHITE },
      { y: -w * 0.88, z: zShoulder, bandColor: COLOR_ROOF },
      { y: -rw, z: s.zTop, bandColor: COLOR_ROOF },
      { y: rw, z: s.zTop, bandColor: COLOR_ROOF },
      { y: w * 0.88, z: zShoulder, bandColor: COLOR_WHITE },
      { y: w * 0.96, z: zWin1, bandColor: winCol },
      { y: w * 0.99, z: zWin0, bandColor: COLOR_WHITE },
      { y: w, z: zStripeMain1, bandColor: COLOR_BLUE },
      { y: w, z: zStripeMain0, bandColor: COLOR_WHITE },
      { y: w, z: zStripeLow1, bandColor: COLOR_BLUE_LIGHT },
      { y: w, z: zStripeLow0, bandColor: COLOR_WHITE },
      { y: w, z: zSkirt, bandColor: COLOR_SKIRT },
      { y: w * 0.9, z: s.zBottom, bandColor: COLOR_SKIRT }
    ];
  };

  for (let i = 0; i < slices.length - 1; i++) {
    const s0 = slices[i];
    const s1 = slices[i + 1];
    const r0 = sampleRing(s0);
    const r1 = sampleRing(s1);
    const count = r0.length;

    for (let k = 0; k < count; k++) {
      const next = (k + 1) % count;
      const a0 = r0[k];
      const b0 = r0[next];
      const a1 = r1[k];
      const b1 = r1[next];
      // Outward facing quad
      pushQuad(
        b,
        [s0.x, a0.y, a0.z],
        [s1.x, a1.y, a1.z],
        [s1.x, b1.y, b1.z],
        [s0.x, b0.y, b0.z],
        a0.bandColor
      );
    }
  }
}

function buildMiddleCar(): MeshBuilder {
  const b = createBuilder();
  const slices: Slice[] = [
    { x: -12.25, halfW: 1.68, zBottom: 0.18, zTop: 3.6, zShoulder: 3.22, roofHalfW: 1.02 },
    { x: 12.25, halfW: 1.68, zBottom: 0.18, zTop: 3.6, zShoulder: 3.22, roofHalfW: 1.02 }
  ];
  loftFuselage(b, slices, true);

  // End caps / gangway diaphragms
  pushBox(b, -12.5, -12.2, -1.2, 1.2, 0.45, 3.15, COLOR_GANGWAY);
  pushBox(b, 12.2, 12.5, -1.2, 1.2, 0.45, 3.15, COLOR_GANGWAY);

  // Underbody bogie fairings
  pushBox(b, -9.8, -6.2, -1.35, 1.35, 0.0, 0.42, COLOR_SKIRT);
  pushBox(b, 6.2, 9.8, -1.35, 1.35, 0.0, 0.42, COLOR_SKIRT);

  // Subtle roof HVAC pods
  pushBox(b, -7.2, -2.5, -0.78, 0.78, 3.55, 3.74, COLOR_ROOF);
  pushBox(b, 2.5, 7.2, -0.78, 0.78, 3.55, 3.74, COLOR_ROOF);

  return b;
}

function buildEndCar(direction: "lead" | "tail"): MeshBuilder {
  const b = createBuilder();

  // Build lead car facing +X (nose at +12.45 m, gangway at -12.25 m)
  const bodySlices: Slice[] = [
    { x: -12.25, halfW: 1.68, zBottom: 0.18, zTop: 3.6, zShoulder: 3.22, roofHalfW: 1.02 },
    { x: 3.2, halfW: 1.68, zBottom: 0.18, zTop: 3.6, zShoulder: 3.22, roofHalfW: 1.02 }
  ];
  const noseSlices: Slice[] = [
    { x: 3.2, halfW: 1.68, zBottom: 0.18, zTop: 3.6, zShoulder: 3.22, roofHalfW: 1.02 },
    { x: 5.8, halfW: 1.62, zBottom: 0.2, zTop: 3.38, zShoulder: 3.02, roofHalfW: 0.92 },
    { x: 8.2, halfW: 1.46, zBottom: 0.22, zTop: 2.68, zShoulder: 2.38, roofHalfW: 0.72 },
    { x: 10.4, halfW: 1.16, zBottom: 0.28, zTop: 1.98, zShoulder: 1.72, roofHalfW: 0.48 },
    { x: 11.9, halfW: 0.72, zBottom: 0.4, zTop: 1.44, zShoulder: 1.24, roofHalfW: 0.26 },
    { x: 12.48, halfW: 0.24, zBottom: 0.56, zTop: 1.06, zShoulder: 0.95, roofHalfW: 0.1 }
  ];

  const mirror = (list: Slice[]): Slice[] =>
    direction === "lead"
      ? list
      : [...list].reverse().map((s) => ({ ...s, x: -s.x }));

  loftFuselage(b, mirror(bodySlices), true);
  loftFuselage(b, mirror(noseSlices), false);

  // Nose tip cap
  const tipX = direction === "lead" ? 12.48 : -12.48;
  const capX0 = direction === "lead" ? 12.4 : -12.48;
  const capX1 = direction === "lead" ? tipX : -12.4;
  pushBox(b, capX0, capX1, -0.24, 0.24, 0.56, 1.06, COLOR_WHITE);

  // Dark cockpit windshield wrap near canopy slope
  const winX0 = direction === "lead" ? 4.8 : -7.4;
  const winX1 = direction === "lead" ? 7.4 : -4.8;
  pushBox(b, winX0, winX1, -1.12, 1.12, 2.55, 3.22, COLOR_WINDOW);

  // Gangway at inner end
  if (direction === "lead") {
    pushBox(b, -12.5, -12.2, -1.2, 1.2, 0.45, 3.15, COLOR_GANGWAY);
  } else {
    pushBox(b, 12.2, 12.5, -1.2, 1.2, 0.45, 3.15, COLOR_GANGWAY);
  }

  // Bogies
  pushBox(b, -9.8, -6.2, -1.35, 1.35, 0.0, 0.42, COLOR_SKIRT);
  pushBox(b, 4.2, 7.6, -1.35, 1.35, 0.0, 0.42, COLOR_SKIRT);

  return b;
}

function packGlb(builder: MeshBuilder): Uint8Array {
  const posArr = new Float32Array(builder.positions);
  const normArr = new Float32Array(builder.normals);
  const colArr = new Float32Array(builder.colors);
  const idxArr = new Uint16Array(builder.indices);

  // Compute position min/max (required by glTF 2.0)
  const minPos = [Infinity, Infinity, Infinity];
  const maxPos = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < posArr.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = posArr[i + k];
      if (v < minPos[k]) minPos[k] = v;
      if (v > maxPos[k]) maxPos[k] = v;
    }
  }

  const align4 = (n: number) => (n + 3) & ~3;
  const posOffset = 0;
  const normOffset = align4(posOffset + posArr.byteLength);
  const colOffset = align4(normOffset + normArr.byteLength);
  const idxOffset = align4(colOffset + colArr.byteLength);
  const binByteLength = align4(idxOffset + idxArr.byteLength);

  const bin = new Uint8Array(binByteLength);
  bin.set(new Uint8Array(posArr.buffer), posOffset);
  bin.set(new Uint8Array(normArr.buffer), normOffset);
  bin.set(new Uint8Array(colArr.buffer), colOffset);
  bin.set(new Uint8Array(idxArr.buffer), idxOffset);

  const gltf = {
    asset: { version: "2.0", generator: "ShinASMR-pilot-procedural" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    materials: [
      {
        name: "ShinkansenProcedural",
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0.14,
          roughnessFactor: 0.34
        },
        doubleSided: false
      }
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              COLOR_0: 2
            },
            indices: 3,
            material: 0
          }
        ]
      }
    ],
    buffers: [{ byteLength: binByteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: posOffset, byteLength: posArr.byteLength, target: 34962 },
      { buffer: 0, byteOffset: normOffset, byteLength: normArr.byteLength, target: 34962 },
      { buffer: 0, byteOffset: colOffset, byteLength: colArr.byteLength, target: 34962 },
      { buffer: 0, byteOffset: idxOffset, byteLength: idxArr.byteLength, target: 34963 }
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: posArr.length / 3,
        type: "VEC3",
        min: minPos,
        max: maxPos
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: normArr.length / 3,
        type: "VEC3"
      },
      {
        bufferView: 2,
        componentType: 5126,
        count: colArr.length / 3,
        type: "VEC3"
      },
      {
        bufferView: 3,
        componentType: 5123,
        count: idxArr.length,
        type: "SCALAR"
      }
    ]
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPaddedLen = align4(jsonBytes.byteLength);
  const totalLen = 12 + 8 + jsonPaddedLen + 8 + binByteLength;

  const glb = new Uint8Array(totalLen);
  const view = new DataView(glb.buffer);

  // Header
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, totalLen, true);

  // JSON chunk
  view.setUint32(12, jsonPaddedLen, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < jsonPaddedLen; i++) {
    glb[20 + i] = 0x20; // space padding per glTF spec
  }

  // BIN chunk
  const binChunkOffset = 20 + jsonPaddedLen;
  view.setUint32(binChunkOffset, binByteLength, true);
  view.setUint32(binChunkOffset + 4, 0x004e4942, true); // "BIN\0"
  glb.set(bin, binChunkOffset + 8);

  return glb;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export type CarGlbSet = {
  leadDataUri: string;
  middleDataUri: string;
  tailDataUri: string;
};

export function createShinkansenCarGlbs(): CarGlbSet {
  const lead = packGlb(buildEndCar("lead"));
  const middle = packGlb(buildMiddleCar());
  const tail = packGlb(buildEndCar("tail"));
  return {
    leadDataUri: `data:model/gltf-binary;base64,${uint8ToBase64(lead)}`,
    middleDataUri: `data:model/gltf-binary;base64,${uint8ToBase64(middle)}`,
    tailDataUri: `data:model/gltf-binary;base64,${uint8ToBase64(tail)}`
  };
}
