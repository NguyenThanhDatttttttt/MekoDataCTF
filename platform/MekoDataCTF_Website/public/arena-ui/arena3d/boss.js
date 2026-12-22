import * as THREE from '../vendor/three/three.module.min.js';
import { buildBossShip } from './ships.js?v=boss4';
import { createBeacon } from './beacon.js?v=2';

const V = () => new THREE.Vector3();
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const STRIKE_SPEED_MULTIPLIER = 1.3 * 1.5; // Previous 30% increase, then 50% faster.
const STRIKE_SECONDS = 5 / STRIKE_SPEED_MULTIPLIER;
// Keep the existing fade-out interval after the lightning reaches its target.
const BEAM_FADE_SECONDS = (1.62 - 1.25) / 1.3;
const BEAM_SECONDS = STRIKE_SECONDS + BEAM_FADE_SECONDS;
const PATROL_SECONDS = 48 / (1.4 * 1.5);

async function lightningTexture(file, tone) {
  const image = new Image();
  image.src = '/arena-ui/assets/' + file;
  const shape = tone === 'red' ? new Image() : image;
  if (tone === 'red') shape.src = '/arena-ui/assets/boss-green.jpeg';
  await image.decode();
  if (tone === 'red') await shape.decode();
  const canvas = document.createElement('canvas');
  canvas.width = shape.width * 2;
  canvas.height = shape.height * 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let mask = pixels;
  if (tone === 'red') {
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = canvas.width;
    maskCanvas.height = canvas.height;
    const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
    maskCtx.drawImage(shape, 0, 0, canvas.width, canvas.height);
    mask = maskCtx.getImageData(0, 0, canvas.width, canvas.height);
  }
  for (let i = 0; i < pixels.data.length; i += 4) {
    const r = mask.data[i], g = mask.data[i + 1], b = mask.data[i + 2];
    const strength = clamp(Math.max((g - Math.max(r, b) - 45) * 2.4,
      (Math.max(r, g, b) - 135) * 1.7) / 130, 0, 1);
    const redDetail = tone === 'red' ? .95 + .05 * clamp((pixels.data[i] - 90) / 150, 0, 1) : 1;
    pixels.data[i] = tone === 'blue' ? 15 + strength * 45 : 255;
    pixels.data[i + 1] = tone === 'blue' ? 85 + strength * 85 : 22;
    pixels.data[i + 2] = tone === 'blue' ? 255 : 36;
    pixels.data[i + 3] = Math.round(strength * redDetail * 255);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.putImageData(pixels, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export async function createCheckerBoss(scene, camera, hud, section, glowTex, onImpact) {
  const [blueTex, redTex] = await Promise.all([
    lightningTexture('boss-green.jpeg', 'blue'),
    lightningTexture('boss-red.jpeg', 'red'),
  ]);
  const model = buildBossShip();
  const group = model.group;
  group.scale.setScalar(1.3 * 0.8);
  const pulseBeacon = createBeacon(group, glowTex, .57, 1.4);
  scene.add(group);
  const label = document.createElement('div');
  label.className = 'boss-plate';
  label.innerHTML = '<img src="/arena-ui/assets/boss-skull.avif" alt=""><b>BOSS</b>';
  hud.appendChild(label);

  const beamGeometry = new THREE.PlaneGeometry(1, 1);
  const beams = [], smoke = [];
  const pendingBatches = new Map();
  const start = V(), end = V(), axis = V(), normal = V(), side = V(), mid = V();
  const basis = new THREE.Matrix4();
  // x/y are normalized screen coordinates; z is world depth. This reaches the
  // actual frame edges regardless of camera aspect ratio or perspective.
  const patrol = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-.76, .55, -7), new THREE.Vector3(.76, .55, -7),
    new THREE.Vector3(.76, -.55, -2), new THREE.Vector3(-.76, -.55, -2),
    new THREE.Vector3(-.76, .18, -10), new THREE.Vector3(.7, -.18, -10),
    new THREE.Vector3(0, .64, -6), new THREE.Vector3(0, -.62, -4),
  ], true, 'catmullrom', .18);
  const routePoint = V(), tangent = V(), targetNdc = V(), currentNdc = V(), shipNdc = V(), ray = V();
  let patrolStarted = false, routePhase = 0, escapeUntil = -1, currentDepth = null;
  const projection = V(), offsetWorld = V();
  let nextSmoke = 0;
  const smokeUntil = new Map();

  function strike(hits, t, batchId) {
    // One shared timestamp means every affected ship is struck on the same frame.
    pendingBatches.set(batchId, hits.length);
    for (const { team, delta, failed = delta < 0 } of hits) {
      const color = failed ? 0xff4056 : 0x39bfff;
      const material = new THREE.MeshBasicMaterial({ map: failed ? redTex : blueTex, color: 0xffffff,
        side: THREE.DoubleSide, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        depthWrite: false, toneMapped: false });
      const mesh = new THREE.Mesh(beamGeometry, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      beams.push({ mesh, team, delta, color, t0: t, hit: false, batchId, failed });
    }
    if (hits.some(hit => !(hit.failed ?? hit.delta < 0) && hit.delta > 0)) {
      document.dispatchEvent(new CustomEvent('arena-sla-lightning', { detail: { duration: STRIKE_SECONDS } }));
    }
    if (!hits.length) document.dispatchEvent(new CustomEvent('checker-impact', { detail: { id: batchId } }));
  }

  function puff(team) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x87919f,
      transparent: true, opacity: .42, depthWrite: false }));
    sprite.position.copy(team.group.position).add(new THREE.Vector3(Math.random() * .8 - .4, .2, 0));
    sprite.scale.setScalar(.25);
    scene.add(sprite);
    smoke.push({ sprite, age: 0, drift: new THREE.Vector3(Math.random() * .3 - .15, .48 + Math.random() * .3, 0) });
  }

  function update(t, dt, teams) {
    camera.updateMatrixWorld();
    routePhase += dt / PATROL_SECONDS;
    const route = routePhase % 1;
    patrol.getPoint(route, routePoint);
    patrol.getTangent(route, tangent);
    const w = section.clientWidth || 1, h = section.clientHeight || 1;
    targetNdc.set(routePoint.x, routePoint.y, 0);
    // Project using the actual camera matrix (including tilt), not camera.z depth.
    const radiusAt = (position, radius) => {
      projection.copy(position).project(camera);
      offsetWorld.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(radius).add(position).project(camera);
      return Math.hypot((offsetWorld.x-projection.x)*w*.5, (offsetWorld.y-projection.y)*h*.5);
    };
    ray.set(routePoint.x, routePoint.y, .5).unproject(camera).sub(camera.position);
    const routeWorld = camera.position.clone().addScaledVector(ray,(routePoint.z-camera.position.z)/ray.z);
    const bossRadius = radiusAt(routeWorld, model.size.x * group.scale.x * .5);
    const obstacles = teams.map(team => {
      const center = team.group.position.clone().project(camera);
      return {center, radius:bossRadius + radiusAt(team.group.position,team.ship.size.x*team.group.scale.x*.5)+28};
    }).filter(o=>o.center.z>=-1&&o.center.z<=1);
    const blocked = point => obstacles.some(o=>Math.hypot((point.x-o.center.x)*w*.5,(point.y-o.center.y)*h*.5)<o.radius);
    const marginX=Math.min(.8,(bossRadius+12)*2/w), marginY=Math.min(.8,(bossRadius+48)*2/h);
    const constrain = point => {point.x=clamp(point.x,-1+marginX,1-marginX);point.y=clamp(point.y,-1+marginY,1-marginY);return point;};
    constrain(targetNdc);
    // Commit to ONE forward escape waypoint. Do not flip repulsion sides every frame.
    if(t >= escapeUntil && blocked(targetNdc)) {
      const candidate = V();
      for(let step=1;step<=72;step++) {
        const advance=step/240;
        patrol.getPoint((routePhase+advance)%1,candidate);constrain(candidate);
        if(!blocked(candidate)) {routePhase+=advance;escapeUntil=t+.65;break;}
      }
      patrol.getPoint(routePhase%1,routePoint);
      targetNdc.set(routePoint.x,routePoint.y,0);constrain(targetNdc);
    }
    if (!patrolStarted) { currentNdc.copy(targetNdc); patrolStarted = true; }
    else {
      const escaping=t<escapeUntil;
      const alpha=1-Math.exp(-dt*(escaping?12:7));
      const dx=(targetNdc.x-currentNdc.x)*w*.5,dy=(targetNdc.y-currentNdc.y)*h*.5;
      const distance=Math.hypot(dx,dy);
      // Bounded screen speed avoids teleporting when selecting the escape waypoint.
      const step=Math.min(alpha,(escaping?1100:650)*dt/Math.max(1,distance));
      currentNdc.lerp(targetNdc,step);
    }
    if (currentDepth === null) currentDepth = routePoint.z;
    else currentDepth += clamp(routePoint.z-currentDepth,-dt*8,dt*8);
    ray.set(currentNdc.x, currentNdc.y, .5).unproject(camera).sub(camera.position);
    group.position.copy(camera.position).addScaledVector(ray, (currentDepth - camera.position.z) / ray.z);
    group.rotation.set(.22 * Math.sin(t * .23) + .1 * tangent.y, t * .38, .18 * Math.sin(t * .19));
    pulseBeacon(t);
    const p = group.position.clone().add(new THREE.Vector3(0, 1.1, 0)).project(camera);
    label.style.transform = `translate3d(${((p.x + 1) * section.clientWidth / 2).toFixed(1)}px,${((1 - p.y) * section.clientHeight / 2).toFixed(1)}px,0) translate(-50%,-100%)`;

    for (let i = beams.length - 1; i >= 0; i--) {
      const beam = beams[i], age = t - beam.t0, u = clamp(age / STRIKE_SECONDS, 0, 1);
      group.localToWorld(start.copy(model.muzzle));
      end.copy(beam.team.group.position).add(new THREE.Vector3(0, .2, 0));
      axis.copy(end).sub(start);
      const distance = axis.length();
      axis.normalize();
      mid.copy(start).addScaledVector(axis, distance * u * .5);
      normal.copy(camera.position).sub(mid);
      normal.addScaledVector(axis, -normal.dot(axis)).normalize();
      side.copy(normal).cross(axis).normalize();
      basis.makeBasis(axis, side, normal);
      beam.mesh.quaternion.setFromRotationMatrix(basis);
      beam.mesh.position.copy(mid);
      beam.mesh.scale.set(Math.max(.01, distance * u), .62 + Math.sin(t * 21) * .04, 1);
      const intensity = beam.failed ? .975 : .65;
      beam.mesh.material.opacity = u < .08 ? intensity * u / .08 : clamp((BEAM_SECONDS - age) / .32, 0, intensity);
      if (u >= 1 && !beam.hit) {
        beam.hit = true;
        onImpact(beam.team, beam.delta, t, beam.color, end.clone(), beam.failed);
        if (beam.failed) smokeUntil.set(beam.team, t + 6);
        const remaining = pendingBatches.get(beam.batchId) - 1;
        if (remaining === 0) {
          pendingBatches.delete(beam.batchId);
          document.dispatchEvent(new CustomEvent('checker-impact', { detail: { id: beam.batchId } }));
        } else pendingBatches.set(beam.batchId, remaining);
      }
      if (age >= BEAM_SECONDS) { scene.remove(beam.mesh); beam.mesh.material.dispose(); beams.splice(i, 1); }
    }
    if (t >= nextSmoke) {
      for (const [team, until] of smokeUntil) {
        if (t >= until) smokeUntil.delete(team);
        else puff(team);
      }
      nextSmoke = t + .11;
    }
    for (let i = smoke.length - 1; i >= 0; i--) {
      const particle = smoke[i]; particle.age += dt;
      particle.sprite.position.addScaledVector(particle.drift, dt);
      particle.sprite.scale.setScalar(.25 + particle.age * .72);
      particle.sprite.material.opacity = .4 * (1 - particle.age / 1.5);
      if (particle.age >= 1.5) { scene.remove(particle.sprite); particle.sprite.material.dispose(); smoke.splice(i, 1); }
    }
  }

  return { group, strike, update };
}


