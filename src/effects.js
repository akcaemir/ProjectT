import * as THREE from 'three';

// Every particle (sparks, dust, debris, smoke, confetti) lives in one batched mesh: a single draw call.
// Unlit material, because it is the cheapest thing the software renderer in Docker can draw.
export function createParticles(scene, cap = 400) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), cap);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  scene.add(mesh);

  const F = () => new Float32Array(cap);
  const x = F(), y = F(), z = F(), vx = F(), vy = F(), vz = F(), life = F(), max = F(), size = F(), grow = F();
  const rx = F(), ry = F(), sx = F(), sy = F(), grav = F(), drag = F(), flat = F(), r = F(), g = F(), b = F();
  const all = [x, y, z, vx, vy, vz, life, max, size, grow, rx, ry, sx, sy, grav, drag, flat, r, g, b];
  const dummy = new THREE.Object3D(), c = new THREE.Color();
  let n = 0;

  // o: count, color (one or a list), speed (sideways), up, life (s), size, gravity (<0 rises), drag,
  //    grow (-1 shrinks away, >0 grows), jitter (spawn spread), flat (confetti)
  function emit(px, py, pz, o = {}) {
    const colors = Array.isArray(o.color) ? o.color : [o.color ?? 0xffffff];
    const count = o.count ?? 1, jit = o.jitter ?? 0.2;
    for (let k = 0; k < count && n < cap; k++, n++) {
      const a = Math.random() * Math.PI * 2, sp = (o.speed ?? 3) * (0.4 + Math.random() * 0.6);
      x[n] = px + (Math.random() - 0.5) * jit; y[n] = py; z[n] = pz + (Math.random() - 0.5) * jit;
      vx[n] = Math.cos(a) * sp; vz[n] = Math.sin(a) * sp; vy[n] = (o.up ?? 3) * (0.5 + Math.random() * 0.7);
      max[n] = life[n] = (o.life ?? 0.6) * (0.7 + Math.random() * 0.6);
      size[n] = (o.size ?? 0.12) * (0.7 + Math.random() * 0.6);
      grow[n] = o.grow ?? -1; grav[n] = o.gravity ?? 12; drag[n] = o.drag ?? 1; flat[n] = o.flat ? 1 : 0;
      rx[n] = Math.random() * 6; ry[n] = Math.random() * 6;
      sx[n] = (Math.random() - 0.5) * 14; sy[n] = (Math.random() - 0.5) * 14;
      c.set(colors[(Math.random() * colors.length) | 0]).multiplyScalar(0.85 + Math.random() * 0.3);
      r[n] = c.r; g[n] = c.g; b[n] = c.b;
    }
  }

  function update(dt) {
    let i = 0;
    while (i < n) {
      life[i] -= dt;
      if (life[i] <= 0) {                        // swap the last particle into this slot
        n--;
        if (i < n) for (const arr of all) arr[i] = arr[n];
        continue;
      }
      const d = Math.exp(-drag[i] * dt);
      vx[i] *= d; vz[i] *= d; vy[i] = vy[i] * d - grav[i] * dt;
      x[i] += vx[i] * dt; y[i] += vy[i] * dt; z[i] += vz[i] * dt;
      if (y[i] < 0.03 && grav[i] > 0) { y[i] = 0.03; vy[i] *= -0.3; vx[i] *= 0.6; vz[i] *= 0.6; }   // bounce
      rx[i] += sx[i] * dt; ry[i] += sy[i] * dt;
      const k = life[i] / max[i];
      const s = grow[i] < 0 ? size[i] * Math.min(1, k * 2.5) : size[i] * (1 + grow[i] * (1 - k));
      dummy.position.set(x[i], y[i], z[i]);
      dummy.rotation.set(rx[i], ry[i], 0);
      if (flat[i]) dummy.scale.set(s, s * 0.12, s * 0.7); else dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.instanceColor.setXYZ(i, r[i], g[i], b[i]);
      i++;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
  }

  return { emit, update, get count() { return n; } };
}
