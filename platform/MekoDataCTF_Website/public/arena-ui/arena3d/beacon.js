import * as THREE from '../vendor/three/three.module.min.js';

// A small round emitter and a radial halo. Both are circular at every viewing angle.
export function createBeacon(parent, glowTexture, y, phase = 0) {
  const mount = new THREE.Group();
  mount.position.set(0, y, 0);
  const lens = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xff2637, toneMapped: false })
  );
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture, color: 0xff2030, transparent: true, opacity: 0.18,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  halo.position.y = 0.025;
  mount.add(halo, lens);
  parent.add(mount);
  return t => {
    const pulse = (1 + Math.sin(t * 2.2 + phase)) * 0.5;
    lens.scale.setScalar(0.82 + pulse * 0.22);
    halo.scale.setScalar(0.26 + pulse * 0.09);
    halo.material.opacity = 0.12 + pulse * 0.16;
  };
}
