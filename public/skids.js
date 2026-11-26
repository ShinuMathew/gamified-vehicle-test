// Tyre skid marks: dark strips laid on the road under sliding wheels, kept in a ring buffer so the
// oldest marks are recycled. Coordinates are the world's local frame (x = east, z = south).
import * as THREE from 'three';

export class SkidMarks {
  constructor(scene, maxQuads = 4000) {
    this.max = maxQuads;
    this.pos = new Float32Array(maxQuads * 6 * 3);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(
      this.geo,
      new THREE.MeshBasicMaterial({ color: 0x141414, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5.5; // after road markings, before anything that writes depth on top
    scene.add(this.mesh);
    this.next = 0;
    this.count = 0;
    this.last = new Map();
  }

  // Extend wheel `id`'s mark to (x, z). width in metres.
  add(id, x, z, width = 0.24) {
    const prev = this.last.get(id);
    this.last.set(id, [x, z]);
    if (!prev) return;
    const dx = x - prev[0];
    const dz = z - prev[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.05 || len > 3) return; // too short to draw, or a teleport
    const nx = (-dz / len) * (width / 2);
    const nz = (dx / len) * (width / 2);
    const y = 0.025;
    const a = [prev[0] + nx, y, prev[1] + nz];
    const b = [prev[0] - nx, y, prev[1] - nz];
    const c = [x - nx, y, z - nz];
    const d = [x + nx, y, z + nz];
    const o = this.next * 18;
    this.pos.set([...a, ...b, ...c, ...a, ...c, ...d], o);
    this.next = (this.next + 1) % this.max;
    this.count = Math.min(this.max, this.count + 1);
    this.geo.setDrawRange(0, this.count * 6);
    this.geo.attributes.position.needsUpdate = true;
  }

  // The wheel stopped sliding: the next add() starts a new strip.
  lift(id) {
    this.last.delete(id);
  }

  clear() {
    this.last.clear();
    this.count = 0;
    this.next = 0;
    this.geo.setDrawRange(0, 0);
  }
}
