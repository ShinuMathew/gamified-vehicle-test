// Player car. Starts as a simple procedural car, then swaps in a detailed glTF model
// ("Car Concept", Khronos glTF Sample Assets, CC-BY 4.0) with a real modelled interior.
// Units are metres; forward is -Z, up is +Y.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const CAR_MODEL_URL =
  'https://cdn.jsdelivr.net/gh/KhronosGroup/glTF-Sample-Assets@e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/CarConcept/glTF-Binary/CarConcept.glb';

const box = (w, h, d, mat, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
};

// Beam from a to b (used for pillars).
function beam(a, b, thick, mat) {
  const A = new THREE.Vector3(...a);
  const B = new THREE.Vector3(...b);
  const m = new THREE.Mesh(new THREE.BoxGeometry(thick, thick, A.distanceTo(B)), mat);
  m.position.copy(A).add(B).multiplyScalar(0.5);
  m.lookAt(B);
  return m;
}

const _q = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);

export class Car {
  constructor(color = 0xb3261e) {
    this.group = new THREE.Group();
    // Sprung mass: the body rolls and pitches on its suspension; the car group itself stays level.
    this.sprung = new THREE.Group();
    this.group.add(this.sprung);
    this.susp = { roll: 0, rollV: 0, pitch: 0, pitchV: 0 };
    this.exterior = new THREE.Group();
    this.shared = new THREE.Group(); // visible in every view (hood, mirrors)
    this.interior = new THREE.Group();
    this.sprung.add(this.exterior, this.shared, this.interior);
    this.driverEye = new THREE.Vector3(-0.37, 1.24, 0.22);
    this.halfLength = 2.4;
    this.wheels = [];

    const paint = new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.28 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0d141c, metalness: 0.9, roughness: 0.08 });
    const black = new THREE.MeshStandardMaterial({ color: 0x141516, roughness: 0.7 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 1, roughness: 0.2 });
    this.headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3d6, emissiveIntensity: 0.8 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1010, emissiveIntensity: 0.5 });
    this.reverseMat = new THREE.MeshStandardMaterial({ color: 0x888888, emissive: 0xffffff, emissiveIntensity: 0 });

    // ---- Exterior ----
    const ex = this.exterior;
    ex.add(box(1.84, 0.52, 4.62, paint, 0, 0.6, 0));
    ex.add(box(1.8, 0.14, 4.4, paint, 0, 0.92, 0.05));
    ex.add(box(1.86, 0.2, 0.25, black, 0, 0.45, -2.3)); // front bumper
    ex.add(box(1.86, 0.2, 0.2, black, 0, 0.45, 2.33)); // rear bumper
    ex.add(box(1.0, 0.18, 0.05, black, 0, 0.66, -2.32)); // grille
    ex.add(box(1.6, 0.06, 0.95, paint, 0, 1.0, 1.75)); // trunk lid

    // Glasshouse: side profile extruded across the car.
    const s = new THREE.Shape();
    s.moveTo(-0.95, 0);
    s.lineTo(-0.2, 0.47);
    s.lineTo(0.8, 0.47);
    s.lineTo(1.3, 0);
    s.closePath();
    const gh = new THREE.ExtrudeGeometry(s, { depth: 1.62, bevelEnabled: false });
    gh.rotateY(-Math.PI / 2).translate(0.81, 0.98, 0);
    const cabin = new THREE.Mesh(gh, glass);
    cabin.castShadow = true;
    ex.add(cabin);
    ex.add(box(1.5, 0.05, 0.95, paint, 0, 1.47, 0.3)); // roof skin
    for (const x of [-0.82, 0.82]) ex.add(box(0.06, 0.48, 0.08, paint, x, 1.2, 0.33)); // B-pillars

    for (const x of [-0.62, 0.62]) {
      const h = box(0.42, 0.13, 0.06, this.headMat, x, 0.8, -2.3);
      const t = box(0.46, 0.14, 0.06, this.tailMat, x, 0.86, 2.31);
      const rv = box(0.12, 0.08, 0.06, this.reverseMat, x * 0.6, 0.86, 2.31);
      ex.add(h, t, rv);
    }

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.1, 4.9),
      new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.4, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    shadow.renderOrder = 6;
    ex.add(shadow);

    const tyreGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 24).rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.26, 10).rotateZ(Math.PI / 2);
    for (const [x, z, front] of [
      [-0.8, -1.42, true],
      [0.8, -1.42, true],
      [-0.8, 1.42, false],
      [0.8, 1.42, false],
    ]) {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.34, z);
      const spin = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, black);
      tyre.castShadow = true;
      spin.add(tyre, new THREE.Mesh(rimGeo, chrome));
      pivot.add(spin);
      ex.add(pivot);
      this.wheels.push({ pivot, spin, front });
    }

    // ---- Shared (seen from the cockpit too) ----
    const hood = box(1.74, 0.06, 1.45, paint, 0, 1.0, -1.55);
    hood.rotation.x = -0.06;
    this.shared.add(hood);
    for (const x of [-1, 1]) {
      this.shared.add(box(0.06, 0.12, 0.2, paint, x * 0.98, 1.08, -0.72));
      this.shared.add(box(0.03, 0.1, 0.17, chrome, x * 1.0, 1.08, -0.72));
    }

    // ---- Interior ----
    const trim = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.85 });
    const soft = new THREE.MeshStandardMaterial({ color: 0x2a2b2f, roughness: 0.95 });
    const liner = new THREE.MeshStandardMaterial({ color: 0x9c968c, roughness: 1 });
    const it = this.interior;
    it.add(box(1.72, 0.24, 0.55, trim, 0, 0.88, -0.9)); // dash body
    const dashTop = box(1.72, 0.05, 0.45, soft, 0, 1.01, -0.84);
    dashTop.rotation.x = 0.12;
    it.add(dashTop);
    it.add(box(0.44, 0.07, 0.2, trim, -0.37, 1.07, -0.7)); // cluster hood
    it.add(box(0.26, 0.34, 0.95, trim, 0, 0.72, -0.25)); // centre console
    it.add(box(0.3, 0.18, 0.02, new THREE.MeshStandardMaterial({ color: 0x0a1a2a, emissive: 0x0d2a44, emissiveIntensity: 0.6 }), 0, 0.9, -0.625)); // infotainment
    for (const x of [-0.87, 0.87]) {
      it.add(box(0.07, 0.5, 1.6, soft, x, 0.82, -0.1)); // door cards
      it.add(box(0.12, 0.04, 1.6, trim, x * 0.97, 1.08, -0.1)); // sill
      it.add(beam([x * 0.92, 1.08, -0.98], [x * 0.75, 1.47, -0.3], 0.07, trim)); // A-pillar
      it.add(box(0.07, 0.42, 0.1, trim, x * 0.95, 1.27, 0.5)); // B-pillar
    }
    it.add(box(1.6, 0.03, 1.4, liner, 0, 1.49, 0.3)); // headliner
    it.add(box(1.55, 0.07, 0.08, liner, 0, 1.46, -0.33)); // header rail
    it.add(box(0.24, 0.07, 0.025, trim, 0, 1.38, -0.4)); // rear-view mirror
    it.add(box(0.45, 0.6, 0.12, soft, 0.37, 0.98, 0.45)); // passenger seat back

    // Instrument cluster with a live canvas readout.
    this.clusterCanvas = document.createElement('canvas');
    this.clusterCanvas.width = 512;
    this.clusterCanvas.height = 160;
    this.clusterTex = new THREE.CanvasTexture(this.clusterCanvas);
    this.clusterTex.colorSpace = THREE.SRGBColorSpace;
    const cluster = new THREE.Mesh(
      new THREE.PlaneGeometry(0.38, 0.12),
      new THREE.MeshBasicMaterial({ map: this.clusterTex, toneMapped: false }),
    );
    cluster.position.set(-0.37, 1.025, -0.6);
    cluster.rotation.x = -0.25;
    it.add(cluster);

    // Steering wheel
    const wheelTilt = new THREE.Group();
    wheelTilt.position.set(-0.37, 0.93, -0.5);
    wheelTilt.rotation.x = -0.38;
    this.steeringWheel = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.02, 10, 40), soft);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.06, 16).rotateX(Math.PI / 2), trim);
    this.steeringWheel.add(rim, hub, box(0.34, 0.035, 0.02, trim, 0, -0.02, 0), box(0.035, 0.16, 0.02, trim, 0, -0.1, 0));
    wheelTilt.add(this.steeringWheel);
    wheelTilt.add(box(0.07, 0.07, 0.3, trim, 0, 0, -0.17)); // column
    it.add(wheelTilt);

    this.setView('chase');
    this._lastCluster = 0;
  }

  // Load the detailed model; the procedural car stays in place until this resolves.
  async loadModel(url = CAR_MODEL_URL, onProgress, opts = {}) {
    const gltf = await new GLTFLoader().loadAsync(url, onProgress);
    const root = gltf.scene;
    const byName = (n) => root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n)) || root.getObjectByName(n);
    if (!byName('BodyUnderside')) return this.fitGeneric(root, opts);
    this.halfLength = 2.25;

    // Drop branding (steering-wheel emblem, licence plate text, tyre sidewall logos below).
    for (const n of ['InteriorSteeringEmblem', 'License Plate']) {
      const o = byName(n);
      if (o) o.visible = false;
    }

    this.brakeMats = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (m.name === 'Glass') {
          // Real transmission re-renders the whole city every frame; tinted transparency looks the same here.
          m.transmission = 0;
          m.transparent = true;
          m.opacity = 0.28;
          m.roughness = 0.04;
          m.depthWrite = false;
          o.castShadow = false;
        }
        if (m.name === 'Tireside') {
          // Sidewall texture carries third-party logos (not covered by the model licence): plain rubber instead.
          for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) m[k] = null;
          m.color.set(0x161616);
          m.roughness = 0.9;
          m.needsUpdate = true;
        }
        if (m.name === 'Brakelight') {
          m.userData.base = m.emissiveIntensity || 1;
          this.brakeMats.push(m);
        }
      }
    });

    // Re-pivot wheels: steer about the model's up axis, spin about its lateral axis.
    const wheels = [];
    for (const name of ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR']) {
      const w = byName(name);
      if (!w) continue;
      // The model ships in a showroom pose with the front wheels turned 30°. Straighten every wheel
      // so its axle lies along the body's lateral axis (model frame: x = left, y = back, z = up).
      const axle = new THREE.Vector3(1, 0, 0).applyQuaternion(w.quaternion);
      const yaw = Math.atan2(axle.y, axle.x) - (axle.x < 0 ? Math.PI : 0);
      if (Math.abs(yaw) > 1e-4) w.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -yaw));
      const pivot = new THREE.Group();
      const spin = new THREE.Group();
      pivot.position.copy(w.position);
      w.parent.add(pivot);
      pivot.add(spin);
      spin.add(w);
      w.position.set(0, 0, 0);
      wheels.push({ pivot, spin, front: name.includes('Front'), model: true });
    }

    const steering = byName('InteriorSteeringCylinder');
    this.steeringModel = steering ? { node: steering, base: steering.quaternion.clone() } : null;

    // The glTF faces +Z; our cars drive towards -Z.
    const holder = new THREE.Group();
    holder.rotation.y = Math.PI;
    holder.add(root);
    this.sprung.add(holder);
    this.model = holder;
    this.wheels = wheels;

    // Driver's eye sits behind the (centre-mounted) steering wheel.
    this.group.updateMatrixWorld(true);
    if (steering) {
      const sw = this.group.worldToLocal(steering.getWorldPosition(new THREE.Vector3()));
      this.driverEye.set(sw.x, sw.y + 0.47, sw.z + 0.72);
    }
    this.setView(this.view);
    return this;
  }

  // Any other car model (e.g. public/models/car.glb): orient, scale to a real length, sit it on the
  // ground, and find wheels / steering wheel by name.
  fitGeneric(root, { yawDeg = 0, length = 4.8 } = {}) {
    const holder = new THREE.Group();
    holder.add(root);
    root.updateMatrixWorld(true);
    let box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const sideways = size.x > size.z * 1.2; // long axis on X → turn it
    holder.rotation.y = Math.PI + (sideways ? Math.PI / 2 : 0) + (yawDeg * Math.PI) / 180;
    holder.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(holder);
    holder.scale.setScalar(length / (box.max.z - box.min.z || 1));
    holder.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(holder);
    const c = box.getCenter(new THREE.Vector3());
    holder.position.set(-c.x, -box.min.y, -c.z);
    const height = box.max.y - box.min.y;

    this.brakeMats = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = true;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (m.transmission > 0 || /glass|window/i.test(m.name)) {
          m.transmission = 0;
          m.transparent = true;
          m.opacity = Math.min(m.opacity, 0.35);
          m.depthWrite = false;
          o.castShadow = false;
        }
        if (/brake|tail/i.test(m.name) && m.emissive) {
          m.userData.base = m.emissiveIntensity || 1;
          this.brakeMats.push(m);
        }
      }
    });

    this.sprung.add(holder);
    this.model = holder;
    this.halfLength = length / 2;
    this.group.updateMatrixWorld(true);

    // Outermost nodes named like wheels become steer/spin pivots.
    const matches = (o, re) => re.test(o.name) && !/steer/i.test(o.name);
    const found = [];
    root.traverse((o) => {
      if (!matches(o, /wheel|tire|tyre/i)) return;
      for (let p = o.parent; p; p = p.parent) if (matches(p, /wheel|tire|tyre/i)) return;
      found.push(o);
    });
    const wheels = [];
    for (const node of found) {
      const centre = this.group.worldToLocal(new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()));
      if (Math.abs(centre.x) < 0.3) continue; // a combined "wheels" node, not a single wheel
      const pivot = new THREE.Group();
      const spin = new THREE.Group();
      pivot.position.copy(centre);
      this.group.add(pivot);
      pivot.add(spin);
      this.group.updateMatrixWorld(true);
      spin.attach(node);
      wheels.push({ pivot, spin, front: centre.z < 0, model: false });
    }
    if (wheels.length >= 2 && wheels.length <= 6) this.wheels = wheels;
    else this.wheels = [];

    let steer = null;
    root.traverse((o) => {
      if (!steer && /steer/i.test(o.name)) steer = o;
    });
    if (steer) {
      const sw = this.group.worldToLocal(new THREE.Box3().setFromObject(steer).getCenter(new THREE.Vector3()));
      this.driverEye.set(sw.x, sw.y + 0.42, sw.z + 0.6);
    } else {
      this.driverEye.set(-0.37, height * 0.82, 0.1);
    }
    this.steeringModel = null;
    this.setView(this.view);
    return this;
  }

  setView(mode) {
    this.view = mode;
    if (this.model) {
      this.exterior.visible = this.shared.visible = this.interior.visible = false;
      this.model.visible = true;
      return;
    }
    this.exterior.visible = mode !== 'cockpit';
    this.interior.visible = mode === 'cockpit';
  }

  updateCluster(mph, rpm, gear, now) {
    if (!this.interior.visible || now - this._lastCluster < 100) return;
    this._lastCluster = now;
    const ctx = this.clusterCanvas.getContext('2d');
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, 512, 160);
    ctx.fillStyle = '#e8eef5';
    ctx.font = 'bold 92px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(Math.round(mph)), 256, 108);
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.fillStyle = '#7f8a99';
    ctx.fillText('MPH', 256, 140);
    ctx.fillStyle = '#ff7a2f';
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillText(gear, 440, 96);
    // RPM arc
    const f = Math.min(1, rpm / 7000);
    ctx.lineWidth = 12;
    ctx.strokeStyle = '#1d2530';
    ctx.beginPath();
    ctx.arc(90, 110, 60, Math.PI, 2 * Math.PI);
    ctx.stroke();
    ctx.strokeStyle = f > 0.85 ? '#ff5468' : '#3ddc84';
    ctx.beginPath();
    ctx.arc(90, 110, 60, Math.PI, Math.PI + Math.PI * f);
    ctx.stroke();
    ctx.fillStyle = '#7f8a99';
    ctx.font = '600 18px system-ui, sans-serif';
    ctx.fillText('RPM', 90, 140);
    this.clusterTex.needsUpdate = true;
  }

  update(s, dt = 1 / 60) {
    this.group.rotation.y = (-s.heading * Math.PI) / 180;

    // Suspension: spring-damper towards roll (outward in turns) and pitch (nose dives under braking,
    // squats under acceleration). ~1.2 Hz, slightly under-damped so it settles with a small bounce.
    const latG = (s.speed * (s.yawRate || 0)) / 9.81;
    const rollTarget = THREE.MathUtils.clamp(-latG * 0.055, -0.06, 0.06);
    const pitchTarget = THREE.MathUtils.clamp((s.accel || 0) * 0.0045, -0.045, 0.03);
    const k = 55;
    const c = 10;
    const h = Math.min(dt, 1 / 30);
    const su = this.susp;
    su.rollV += (k * (rollTarget - su.roll) - c * su.rollV) * h;
    su.roll += su.rollV * h;
    su.pitchV += (k * (pitchTarget - su.pitch) - c * su.pitchV) * h;
    su.pitch += su.pitchV * h;
    this.sprung.rotation.set(su.pitch, 0, su.roll);
    for (const w of this.wheels) {
      // Front wheels show the actual road-wheel angle from the physics (less lock at speed), max ~34°.
      const angle = THREE.MathUtils.clamp(s.steerAngle ?? s.steer * 0.55, -0.6, 0.6);
      if (w.model) {
        // model frame: x = left, y = rearward, z = up
        w.spin.rotation.x = s.wheelSpin;
        if (w.front) w.pivot.rotation.z = angle;
      } else {
        w.spin.rotation.x = -s.wheelSpin;
        if (w.front) w.pivot.rotation.y = angle;
      }
    }
    this.steeringWheel.rotation.z = s.steer * 2.4;
    if (this.steeringModel) {
      const { node, base } = this.steeringModel;
      node.quaternion.copy(base).multiply(_q.setFromAxisAngle(_yAxis, -s.steer * 2.4));
    }
    for (const m of this.brakeMats || []) m.emissiveIntensity = m.userData.base * (s.braking ? 6 : 1);
    this.tailMat.emissiveIntensity = s.braking ? 3 : 0.5;
    this.reverseMat.emissiveIntensity = s.speed < -0.2 ? 2 : 0;
  }
}
