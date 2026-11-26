// Lightweight traffic vehicles built from real-world side profiles (a few thousand triangles each,
// so dozens can be on screen). Forward is -Z, up is +Y, units are metres.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Paint colours weighted roughly like the US car parc.
const PAINT = [
  [0xf2f2f0, 24], [0x111214, 20], [0x8e9196, 16], [0x5b5f66, 12], [0x1d3557, 8],
  [0x8b1e24, 8], [0xb9ad97, 4], [0x2f4a3a, 3], [0x3a6ea5, 3], [0xc2c5c9, 2],
];
export function pickPaint(r) {
  let t = r * PAINT.reduce((a, [, w]) => a + w, 0);
  for (const [c, w] of PAINT) if ((t -= w) <= 0) return c;
  return PAINT[0][0];
}

// Side profiles: [z, y] points (z = -L/2 is the front). `glass` is the greenhouse.
const TYPES = {
  sedan: {
    L: 4.8, W: 1.84, wheelR: 0.34, axles: [-1.45, 1.4], weight: 34,
    body: [[-2.4, 0.32], [-2.45, 0.7], [-2.25, 0.86], [-1.05, 0.96], [1.6, 0.99], [2.33, 0.9], [2.42, 0.62], [2.36, 0.32]],
    glass: [[-1.08, 0.95], [-0.35, 1.43], [0.85, 1.45], [1.62, 0.98]],
  },
  suv: {
    L: 4.85, W: 1.95, wheelR: 0.39, axles: [-1.5, 1.45], weight: 28,
    body: [[-2.42, 0.42], [-2.46, 0.95], [-2.2, 1.12], [-1.25, 1.17], [2.38, 1.17], [2.44, 0.5]],
    glass: [[-1.28, 1.16], [-0.62, 1.74], [2.25, 1.77], [2.38, 1.16]],
  },
  pickup: {
    L: 5.7, W: 2.0, wheelR: 0.41, axles: [-1.85, 1.7], weight: 14,
    body: [[-2.85, 0.48], [-2.87, 1.02], [-2.55, 1.16], [-1.05, 1.2], [2.85, 1.2], [2.85, 0.48]],
    glass: [[-1.08, 1.19], [-0.45, 1.83], [0.62, 1.85], [0.72, 1.19]],
    bed: [0.78, 2.82],
  },
  van: {
    L: 5.3, W: 2.0, wheelR: 0.37, axles: [-1.7, 1.75], weight: 8,
    body: [[-2.65, 0.42], [-2.68, 1.0], [-2.25, 1.18], [-1.05, 1.2], [-1.05, 2.2], [2.65, 2.2], [2.65, 0.42]],
    glass: [[-2.28, 1.17], [-1.62, 2.06], [-1.0, 2.1], [-1.0, 1.17]],
  },
  boxtruck: {
    L: 7.6, W: 2.45, wheelR: 0.5, axles: [-2.5, 2.3], weight: 5,
    body: [[-3.8, 0.55], [-3.82, 1.35], [-3.5, 1.5], [-2.2, 1.55], [-2.2, 3.3], [3.8, 3.3], [3.8, 0.55]],
    glass: [[-3.52, 1.48], [-3.0, 2.35], [-2.25, 2.38], [-2.25, 1.48]],
    cargo: [-2.15, 3.8, 3.35],
  },
  bus: {
    L: 12.2, W: 2.55, wheelR: 0.5, axles: [-3.9, 3.3], weight: 3,
    body: [[-6.1, 0.4], [-6.12, 2.9], [-5.9, 3.1], [6.1, 3.1], [6.1, 0.4]],
    windowBand: [1.4, 2.6],
  },
  taxi: {
    L: 4.8, W: 1.84, wheelR: 0.34, axles: [-1.45, 1.4], weight: 6, paint: 0xf2b705,
    body: [[-2.4, 0.32], [-2.45, 0.7], [-2.25, 0.86], [-1.05, 0.96], [1.6, 0.99], [2.33, 0.9], [2.42, 0.62], [2.36, 0.32]],
    glass: [[-1.08, 0.95], [-0.35, 1.43], [0.85, 1.45], [1.62, 0.98]],
    roofSign: true,
  },
};

// Split long profile edges so the body has enough vertices to dent locally in a crash.
function densify(points, maxLen = 0.3) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const [z0, y0] = points[i];
    const [z1, y1] = points[(i + 1) % points.length];
    const n = Math.max(1, Math.ceil(Math.hypot(z1 - z0, y1 - y0) / maxLen));
    for (let k = 0; k < n; k++) out.push([z0 + ((z1 - z0) * k) / n, y0 + ((y1 - y0) * k) / n]);
  }
  return out;
}

function extrude(points, width, bevel = 0.06) {
  const s = new THREE.Shape();
  densify(points).forEach(([z, y], i) => (i ? s.lineTo(-z, y) : s.moveTo(-z, y)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: width - bevel * 2,
    steps: 6,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 4,
  });
  // shape x = -z (forward), extruded along +Z → rotate so extrusion runs across the car (X)
  g.rotateY(Math.PI / 2);
  g.translate(-(width - bevel * 2) / 2, 0, 0);
  return g;
}

const shared = {};
function materials() {
  if (shared.glass) return shared;
  shared.glass = new THREE.MeshStandardMaterial({ color: 0x0c1218, metalness: 0.9, roughness: 0.06 });
  shared.black = new THREE.MeshStandardMaterial({ color: 0x151617, roughness: 0.75 });
  shared.rubber = new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.92 });
  shared.rim = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.9, roughness: 0.3 });
  shared.head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3d6, emissiveIntensity: 0.9 });
  shared.cargo = new THREE.MeshStandardMaterial({ color: 0xe9e9e6, roughness: 0.6 });
  shared.sign = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffe9a8, emissiveIntensity: 0.6 });
  shared.wheelGeo = {};
  return shared;
}

function wheelGeo(r) {
  const m = materials();
  if (!m.wheelGeo[r]) {
    m.wheelGeo[r] = {
      tyre: new THREE.CylinderGeometry(r, r, 0.26, 18).rotateZ(Math.PI / 2),
      rim: new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.28, 10).rotateZ(Math.PI / 2),
    };
  }
  return m.wheelGeo[r];
}

export const VEHICLE_TYPES = Object.keys(TYPES);

export function pickVehicleType(r) {
  let t = r * Object.values(TYPES).reduce((a, v) => a + v.weight, 0);
  for (const [k, v] of Object.entries(TYPES)) if ((t -= v.weight) <= 0) return k;
  return 'sedan';
}

export function buildVehicle(type, seed = Math.random()) {
  const T = TYPES[type];
  const m = materials();
  const group = new THREE.Group();
  const paintColor = T.paint ?? (type === 'bus' ? [0xf4f4f2, 0x1f4e8c, 0xf2b705][Math.floor(seed * 3)] : pickPaint(seed));
  const paint = new THREE.MeshStandardMaterial({ color: paintColor, metalness: 0.55, roughness: 0.32 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1010, emissiveIntensity: 0.5 });
  const amber = new THREE.MeshStandardMaterial({ color: 0x553300, emissive: 0xff9a00, emissiveIntensity: 0 });
  const glass = m.glass.clone(); // per vehicle, so damage can crack it
  const add = (geo, mat, cast = true) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const body = add(extrude(T.body, T.W), paint);
  if (T.glass) add(extrude(T.glass, T.W - 0.08, 0.04), glass).userData.glass = true;
  if (T.bed) {
    const [z0, z1] = T.bed;
    const bed = new THREE.BoxGeometry(T.W - 0.24, 0.3, z1 - z0 - 0.12).translate(0, 1.11, (z0 + z1) / 2);
    add(bed, m.black);
  }
  if (T.cargo) {
    const [z0, z1, h] = T.cargo;
    add(new THREE.BoxGeometry(T.W + 0.04, h - 1.5, z1 - z0).translate(0, 1.5 + (h - 1.5) / 2, (z0 + z1) / 2), m.cargo);
  }
  if (T.windowBand) {
    const [y0, y1] = T.windowBand;
    add(new THREE.BoxGeometry(T.W + 0.02, y1 - y0, T.L - 1.2).translate(0, (y0 + y1) / 2, 0.2), glass).userData.glass = true;
    add(new THREE.BoxGeometry(T.W - 0.1, 1.2, 0.05).translate(0, 2.0, -T.L / 2 - 0.01), glass).userData.glass = true; // windscreen
  }
  if (T.roofSign) add(new THREE.BoxGeometry(0.7, 0.22, 0.26).translate(0, 1.56, 0.25), m.sign);

  // bumpers, lights
  // Lights and bumpers sit just proud of the (bevelled) body ends.
  const front = Math.min(...T.body.map(([z]) => z)) - 0.07;
  const rear = Math.max(...T.body.map(([z]) => z)) + 0.07;
  const lightY = T.body[1][1] - 0.12;
  add(new THREE.BoxGeometry(T.W, 0.18, 0.12).translate(0, T.body[0][1] + 0.08, front - 0.02), m.black);
  add(new THREE.BoxGeometry(T.W, 0.18, 0.12).translate(0, T.body[0][1] + 0.08, rear + 0.02), m.black);
  for (const x of [-1, 1]) {
    const lx = x * (T.W / 2 - 0.28);
    add(new THREE.BoxGeometry(0.36, 0.12, 0.05).translate(lx, lightY, front - 0.04), m.head, false);
    add(new THREE.BoxGeometry(0.34, 0.14, 0.05).translate(lx, lightY + 0.04, rear + 0.04), tail, false);
    add(new THREE.BoxGeometry(0.12, 0.1, 0.05).translate(x * (T.W / 2 - 0.08), lightY, front - 0.04), amber, false);
    add(new THREE.BoxGeometry(0.12, 0.1, 0.05).translate(x * (T.W / 2 - 0.08), lightY + 0.04, rear + 0.04), amber, false);
  }

  // wheels
  const wg = wheelGeo(T.wheelR);
  const wheels = [];
  for (const z of T.axles) {
    for (const x of [-1, 1]) {
      const spin = new THREE.Group();
      spin.position.set(x * (T.W / 2 - 0.12), T.wheelR, z);
      const tyre = new THREE.Mesh(wg.tyre, m.rubber);
      tyre.castShadow = true;
      spin.add(tyre, new THREE.Mesh(wg.rim, m.rim));
      group.add(spin);
      wheels.push(spin);
    }
  }

  // soft contact shadow
  const blob = new THREE.Mesh(
    new THREE.PlaneGeometry(T.W + 0.3, T.L + 0.3),
    new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }),
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.02;
  blob.renderOrder = 6;
  group.add(blob);

  return { group, type, length: T.L, width: T.W, wheelR: T.wheelR, wheels, tail, amber, body, paint };
}

// Parked cars: mostly everyday cars, a few vans and pickups, the odd taxi.
export function PARKED_MIX(r) {
  if (r < 0.45) return 'sedan';
  if (r < 0.75) return 'suv';
  if (r < 0.86) return 'pickup';
  if (r < 0.95) return 'van';
  return 'taxi';
}

// Each parked vehicle type baked once into a few merged geometries (one per material), so whole streets
// of parked cars render as a handful of InstancedMeshes. Paint is white here and tinted per instance.
let parkedTpl = null;
export function getParkedTemplates() {
  if (parkedTpl) return parkedTpl;
  const m = materials();
  const paintMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.55, roughness: 0.32 });
  const tailOff = new THREE.MeshStandardMaterial({ color: 0x5a0a0a, roughness: 0.4 });
  const amberOff = new THREE.MeshStandardMaterial({ color: 0x6b4a10, roughness: 0.4 });
  const headOff = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.5, roughness: 0.2 });
  parkedTpl = {};
  for (const type of ['sedan', 'suv', 'pickup', 'van', 'taxi']) {
    const v = buildVehicle(type, 0.5);
    v.group.updateMatrixWorld(true);
    const parts = new Map();
    v.group.traverse((o) => {
      if (!o.isMesh) return;
      let key;
      let mat;
      if (o.material === v.paint) [key, mat] = ['paint', paintMat];
      else if (o.material.transparent) [key, mat] = ['blob', o.material];
      else if (o.material === v.tail) [key, mat] = ['tail', tailOff];
      else if (o.material === v.amber) [key, mat] = ['amber', amberOff];
      else if (o.userData.glass) [key, mat] = ['glass', m.glass];
      else if (o.material === m.head) [key, mat] = ['head', headOff];
      else [key, mat] = [o.material.uuid, o.material];
      let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
      if (g.index) g = g.toNonIndexed();
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      if (!parts.has(key)) parts.set(key, { mat, geos: [] });
      parts.get(key).geos.push(g);
    });
    parkedTpl[type] = [...parts.entries()].map(([key, { mat, geos }]) => ({ key, mat, geometry: mergeGeometries(geos) }));
  }
  return parkedTpl;
}

// Draws the parked cars near the player: one InstancedMesh per (type, material), refilled every update
// with the closest cars. Every parked car stays solid for collisions regardless (world grid).
export class ParkedField {
  constructor(scene, { radius = 250, cap = 1200 } = {}) {
    this.radius = radius;
    this.cap = cap;
    this.meshes = {};
    const tpl = getParkedTemplates();
    for (const [type, parts] of Object.entries(tpl)) {
      this.meshes[type] = parts.map((part) => {
        const im = new THREE.InstancedMesh(part.geometry, part.mat, cap);
        im.count = 0;
        im.frustumCulled = false;
        im.castShadow = part.key !== 'blob';
        im.receiveShadow = part.key !== 'blob';
        if (part.key === 'blob') im.renderOrder = 6;
        if (part.key === 'paint') im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
        scene.add(im);
        return { key: part.key, im };
      });
    }
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3(1, 1, 1);
    this._c = new THREE.Color();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  update(parkedIter, cx, cz) {
    const counts = {};
    for (const type of Object.keys(this.meshes)) counts[type] = 0;
    const r2 = this.radius * this.radius;
    for (const p of parkedIter) {
      const dx = p.x - cx;
      const dz = p.z - cz;
      if (dx * dx + dz * dz > r2) continue;
      const i = counts[p.type];
      if (i >= this.cap) continue;
      // model faces -Z: heading of (fx, fz) is atan2(fx, -fz); rotation.y = -heading
      this._q.setFromAxisAngle(this._up, -Math.atan2(p.fx, -p.fz));
      this._m.compose(this._p.set(p.x, 0, p.z), this._q, this._s);
      for (const { key, im } of this.meshes[p.type]) {
        im.setMatrixAt(i, this._m);
        if (key === 'paint') im.setColorAt(i, this._c.setHex(p.color));
      }
      counts[p.type] = i + 1;
    }
    for (const [type, list] of Object.entries(this.meshes)) {
      for (const { im } of list) {
        im.count = counts[type];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
      }
    }
  }
}
