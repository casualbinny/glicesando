import * as THREE from 'three';

export interface MergedGeometryOptions {
  defaultColor?: THREE.Color;
}

/**
 * Merges multiple indexed/non-indexed BufferGeometries into one geometry
 * preserving position, normal, and vertex color attributes.
 */
export function mergeColoredGeometries(
  geos: THREE.BufferGeometry[],
  defaultColor = new THREE.Color(1, 1, 1)
): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;

  for (const g of geos) {
    totalVerts += g.attributes.position.count;
    totalIndices += g.index ? g.index.count : g.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;

  for (const g of geos) {
    const pos = g.attributes.position;
    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }
    const norm = g.attributes.normal;
    const col = g.attributes.color;
    const count = pos.count;

    positions.set(pos.array as Float32Array, vOffset * 3);
    normals.set(norm.array as Float32Array, vOffset * 3);

    if (col) {
      colors.set(col.array as Float32Array, vOffset * 3);
    } else {
      for (let i = 0; i < count; i++) {
        colors[(vOffset + i) * 3] = defaultColor.r;
        colors[(vOffset + i) * 3 + 1] = defaultColor.g;
        colors[(vOffset + i) * 3 + 2] = defaultColor.b;
      }
    }

    if (g.index) {
      const idx = g.index.array;
      for (let i = 0; i < idx.length; i++) {
        indices[iOffset + i] = idx[i] + vOffset;
      }
      iOffset += idx.length;
    } else {
      for (let i = 0; i < count; i++) {
        indices[iOffset + i] = vOffset + i;
      }
      iOffset += count;
    }

    vOffset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  return merged;
}

function paintVertexColor(
  geo: THREE.BufferGeometry,
  colorFn: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => [number, number, number]
): THREE.BufferGeometry {
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const [r, g, b] = colorFn(
      pos.getX(i),
      pos.getY(i),
      pos.getZ(i),
      norm.getX(i),
      norm.getY(i),
      norm.getZ(i)
    );
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export const PINE_TIERS = [
  { radius: 1.76, height: 1.62, y: 1.74, lobes: 7 },
  { radius: 1.5, height: 1.52, y: 2.56, lobes: 7 },
  { radius: 1.24, height: 1.42, y: 3.36, lobes: 6 },
  { radius: 0.96, height: 1.32, y: 4.12, lobes: 6 },
  { radius: 0.64, height: 1.22, y: 4.86, lobes: 5 },
] as const;

/**
 * Helper: creates a tapered wooden branch oriented from `start` to `end`.
 */
function createBranchSegment(
  start: THREE.Vector3,
  end: THREE.Vector3,
  radiusBase: number,
  radiusTip: number,
  radialSegs = 5
): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(end, start);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radiusTip, radiusBase, len, radialSegs, 1);
  // Orient cylinder (+Y) along dir
  const quat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.clone().normalize()
  );
  const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
  const mat = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
  geo.applyMatrix4(mat);
  return geo;
}

/**
 * Sculpted 5-tier stylized low-poly Nordic pine foliage matching the Stitch renders:
 * thick, crisp faceted snow-draped upper boughs with rich dark-evergreen pine skirts
 * peeking cleanly underneath each tier for strong silhouette contrast and glowing fairy-light pop.
 */
export function createDetailedSnowPineFoliageGeometry(): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];

  for (let tIdx = 0; tIdx < PINE_TIERS.length; tIdx++) {
    const tier = PINE_TIERS[tIdx];
    const radialSegs = tier.lobes;
    const twist = tIdx * 0.62;

    // 1. Deep alpine-evergreen lower skirt peeking beneath the snow blanket
    const greenSkirt = new THREE.ConeGeometry(
      tier.radius * 1.02,
      tier.height * 0.72,
      radialSegs,
      2
    );
    const gPos = greenSkirt.attributes.position;
    for (let i = 0; i < gPos.count; i++) {
      const x = gPos.getX(i);
      const y = gPos.getY(i);
      const z = gPos.getZ(i);
      const ang = Math.atan2(z, x);
      const bottomFactor = THREE.MathUtils.clamp(
        (tier.height * 0.36 - y) / Math.max(0.1, tier.height * 0.72),
        0,
        1
      );
      const scallop = 1 + 0.14 * bottomFactor * Math.cos(ang * radialSegs + 0.4);
      const droop = -0.14 * bottomFactor * Math.max(0, Math.cos(ang * radialSegs + 0.4));
      gPos.setXYZ(i, x * scallop, y + droop, z * scallop);
    }
    greenSkirt.rotateY(twist);
    greenSkirt.translate(0, tier.y - tier.height * 0.12, 0);
    greenSkirt.computeVertexNormals();
    paintVertexColor(greenSkirt, (_x, y, _z, _nx, ny) => {
      const h = THREE.MathUtils.clamp((y - 0.8) / 4.8, 0, 1);
      const shade = THREE.MathUtils.clamp(ny * 0.45 + 0.48, 0.25, 1.0);
      return [
        THREE.MathUtils.lerp(0.06, 0.14, shade) + h * 0.04,
        THREE.MathUtils.lerp(0.18, 0.34, shade) + h * 0.06,
        THREE.MathUtils.lerp(0.17, 0.3, shade) + h * 0.05,
      ];
    });
    geos.push(greenSkirt);

    // 2. Sculpted thick faceted snow blanket resting cleanly over the tier
    const snowCap = new THREE.ConeGeometry(
      tier.radius * 0.96,
      tier.height * 0.86,
      radialSegs,
      2
    );
    const sPos = snowCap.attributes.position;
    for (let i = 0; i < sPos.count; i++) {
      const x = sPos.getX(i);
      const y = sPos.getY(i);
      const z = sPos.getZ(i);
      const ang = Math.atan2(z, x);
      const bottomFactor = THREE.MathUtils.clamp(
        (tier.height * 0.43 - y) / Math.max(0.1, tier.height * 0.86),
        0,
        1
      );
      const scallop = 1 + 0.16 * bottomFactor * Math.cos(ang * radialSegs + 0.4);
      const driftDroop = -0.1 * bottomFactor * (0.5 + 0.5 * Math.cos(ang * radialSegs + 0.4));
      sPos.setXYZ(i, x * scallop, y + driftDroop, z * scallop);
    }
    snowCap.rotateY(twist);
    snowCap.translate(0, tier.y + tier.height * 0.05, 0);
    snowCap.computeVertexNormals();
    paintVertexColor(snowCap, (_x, y, _z, _nx, ny) => {
      const top = THREE.MathUtils.clamp(ny * 0.68 + 0.46, 0.38, 1.0);
      const heightLift = THREE.MathUtils.clamp((y - 1.0) / 4.8, 0, 1) * 0.1;
      const s = THREE.MathUtils.clamp(top + heightLift, 0.42, 1.0);
      return [
        THREE.MathUtils.lerp(0.68, 0.96, s),
        THREE.MathUtils.lerp(0.79, 0.99, s),
        THREE.MathUtils.lerp(0.92, 1.0, s),
      ];
    });
    geos.push(snowCap);
  }

  // 3. Crisp faceted snow-draped apex spire
  const spire = new THREE.ConeGeometry(0.46, 1.15, 5, 1);
  spire.translate(0, 5.56, 0);
  paintVertexColor(spire, (_x, y) => {
    const tip = THREE.MathUtils.smoothstep(y, 5.05, 6.05);
    return [
      THREE.MathUtils.lerp(0.76, 0.98, tip),
      THREE.MathUtils.lerp(0.86, 0.99, tip),
      THREE.MathUtils.lerp(0.96, 1.0, tip),
    ];
  });
  geos.push(spire);

  return mergeColoredGeometries(geos);
}

/**
 * Detailed full-height flared timber pine trunk with gnarled root buttresses,
 * organic bark ridges, and tiered outward wooden branches & forked twigs visible
 * beneath the evergreen boughs.
 */
export function createDetailedPineTrunkGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Full-height tapered trunk from ground (y=0) to crown (y=5.15)
  const trunk = new THREE.CylinderGeometry(0.045, 0.34, 5.15, 8, 6);
  const pos = trunk.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i); // -2.575 to +2.575
    const z = pos.getZ(i);
    const worldY = y + 2.575;
    const ang = Math.atan2(z, x);

    // 5 flared root buttresses at base + subtle bark furrow ridges up the trunk
    const rootMask = Math.max(0, 1 - worldY / 1.15);
    const rootFlare = 1 + 0.42 * rootMask * rootMask * (0.55 + 0.45 * Math.sin(ang * 5 + 0.4));
    const barkFurrow = 1 + 0.06 * Math.sin(ang * 7 + worldY * 2.4);
    const bendX = Math.sin(worldY * 0.7) * 0.045;
    const bendZ = Math.cos(worldY * 0.55) * 0.035;

    pos.setXYZ(
      i,
      x * rootFlare * barkFurrow + bendX,
      y,
      z * rootFlare * barkFurrow + bendZ
    );
  }
  trunk.translate(0, 2.575, 0);
  trunk.computeVertexNormals();

  paintVertexColor(trunk, (x, y, z, _nx, ny) => {
    const ang = Math.atan2(z, x);
    const ridge = 0.5 + 0.5 * Math.sin(ang * 7 + y * 2.4);
    const frostRoot = THREE.MathUtils.smoothstep(ny, 0.55, 0.9) * (y < 0.75 ? 0.55 : 0);
    const r = THREE.MathUtils.lerp(0.2, 0.36, ridge * 0.7 + 0.2);
    const g = THREE.MathUtils.lerp(0.14, 0.25, ridge * 0.7 + 0.2);
    const b = THREE.MathUtils.lerp(0.11, 0.19, ridge * 0.7 + 0.2);
    return [
      THREE.MathUtils.lerp(r, 0.88, frostRoot),
      THREE.MathUtils.lerp(g, 0.94, frostRoot),
      THREE.MathUtils.lerp(b, 0.99, frostRoot),
    ];
  });
  parts.push(trunk);

  // 2. Outward wooden primary branches + forked secondary twigs aligned beneath each pine whorl
  for (let tIdx = 0; tIdx < PINE_TIERS.length - 1; tIdx++) {
    const tier = PINE_TIERS[tIdx];
    const whorlY = tier.y - tier.height * 0.27;
    const branchCount = Math.min(5, tier.lobes);
    const angleOffset = tIdx * 0.74;

    for (let b = 0; b < branchCount; b++) {
      const az = (b / branchCount) * Math.PI * 2 + angleOffset + 0.12;
      const len = tier.radius * 0.76;
      const start = new THREE.Vector3(0, whorlY + 0.06, 0);
      const end = new THREE.Vector3(
        Math.cos(az) * len,
        whorlY - len * 0.22,
        -Math.sin(az) * len
      );
      const rBase = Math.max(0.032, 0.072 - tIdx * 0.011);
      const rTip = rBase * 0.38;

      const branch = createBranchSegment(start, end, rBase, rTip, 5);
      paintVertexColor(branch, (_x, _y, _z, _nx, ny) => {
        const shade = THREE.MathUtils.clamp(ny * 0.4 + 0.5, 0.2, 1);
        return [
          THREE.MathUtils.lerp(0.19, 0.34, shade),
          THREE.MathUtils.lerp(0.13, 0.23, shade),
          THREE.MathUtils.lerp(0.1, 0.17, shade),
        ];
      });
      parts.push(branch);

      // Forked wooden sub-twig on the lowest 2 tiers (most visible to the gliding skater!)
      if (tIdx < 2 && b % 2 === 0) {
        const forkStart = start.clone().lerp(end, 0.46);
        const sideSign = b % 4 === 0 ? 1 : -1;
        const forkAz = az + sideSign * 0.48;
        const forkLen = len * 0.45;
        const forkEnd = new THREE.Vector3(
          forkStart.x + Math.cos(forkAz) * forkLen,
          forkStart.y - 0.1,
          forkStart.z - Math.sin(forkAz) * forkLen
        );
        const twig = createBranchSegment(forkStart, forkEnd, rBase * 0.55, rTip * 0.6, 4);
        paintVertexColor(twig, () => [0.25, 0.17, 0.13]);
        parts.push(twig);
      }
    }
  }

  // 3. One or two rustic low deadwood snag stubs below the lowest boughs
  for (const stubIdx of [0, 1]) {
    const az = stubIdx * 2.7 + 0.9;
    const start = new THREE.Vector3(0, 0.78 + stubIdx * 0.24, 0);
    const end = new THREE.Vector3(
      Math.cos(az) * 0.55,
      0.66 + stubIdx * 0.26,
      -Math.sin(az) * 0.55
    );
    const snag = createBranchSegment(start, end, 0.055, 0.018, 4);
    paintVertexColor(snag, () => [0.28, 0.21, 0.17]);
    parts.push(snag);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Helper: chisels an icosahedron into stratified alpine granite with horizontal
 * cleavage ledges, flat grounded bottom, and angular fracture planes.
 */
function sculptGraniteRock(
  radius: number,
  detail: number,
  seed: number,
  scaleX: number,
  scaleY: number,
  scaleZ: number
): THREE.BufferGeometry {
  const rock = new THREE.IcosahedronGeometry(radius, detail);
  const pos = rock.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    const n1 = Math.sin(x * 3.4 + seed) * Math.cos(z * 3.1 - seed * 0.7);
    const n2 = Math.cos(y * 4.8 + x * 2.5 + seed * 1.3);
    // Horizontal alpine slate/granite strata ledges
    const strata = Math.sin(y * 8.5 + seed) * 0.055;
    // Angular cleavage facet flattening
    const facet = 1 + 0.17 * n1 + 0.11 * n2 + strata;

    let sy = y * facet * scaleY;
    // Grounded flat base so rocks embed cleanly into snowy embankments
    if (sy < -radius * 0.35 * scaleY) {
      sy = THREE.MathUtils.lerp(sy, -radius * 0.38 * scaleY, 0.65);
    }
    pos.setXYZ(i, x * facet * scaleX, sy, z * facet * scaleZ);
  }
  rock.computeVertexNormals();

  paintVertexColor(rock, (x, y, z, nx, ny) => {
    // Deep crevice AO + stratified granite banding + frost/lichen mineral flecks + snow ledges
    const strataBand = 0.5 + 0.5 * Math.sin(y * 11.0 + x * 2.4 + seed);
    const crevice = THREE.MathUtils.clamp((y / Math.max(0.2, radius) + 0.55) * 0.75, 0.25, 1.0);
    const mineral = Math.max(0, Math.sin(x * 7.2 - z * 6.5 + seed)) * 0.08;
    const ridgeHighlight = Math.abs(nx) * 0.08;

    const baseR = THREE.MathUtils.lerp(0.18, 0.42, strataBand * 0.55 + crevice * 0.45) + ridgeHighlight;
    const baseG = THREE.MathUtils.lerp(0.22, 0.48, strataBand * 0.55 + crevice * 0.45) + mineral + ridgeHighlight;
    const baseB = THREE.MathUtils.lerp(0.28, 0.57, strataBand * 0.55 + crevice * 0.45) + mineral * 0.7 + ridgeHighlight;

    // Snow accumulation clinging to upward granite ledges
    const snowMask = THREE.MathUtils.smoothstep(ny + y * 0.28, 0.46, 0.72);
    return [
      THREE.MathUtils.lerp(baseR, 0.93, snowMask),
      THREE.MathUtils.lerp(baseG, 0.97, snowMask),
      THREE.MathUtils.lerp(baseB, 1.0, snowMask),
    ];
  });

  return rock;
}

/**
 * Multi-stone stratified alpine granite rock cluster with interlocking flanking stones,
 * sculpted overhanging snowdrift pillows, and delicate winter icicle teeth.
 */
export function createSnowCappedBoulderGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Primary chiseled stratified granite outcrop
  const mainRock = sculptGraniteRock(1.0, 2, 1.4, 1.12, 0.86, 0.98);
  mainRock.translate(0, 0.16, 0);
  parts.push(mainRock);

  // 2. Interlocking secondary flanking stone (left-front)
  const sideRockA = sculptGraniteRock(0.58, 1, 4.7, 1.18, 0.72, 0.94);
  sideRockA.rotateY(0.85);
  sideRockA.translate(-0.78, -0.02, 0.42);
  parts.push(sideRockA);

  // 3. Smaller angular wedge stone (right-back)
  const sideRockB = sculptGraniteRock(0.46, 1, 8.2, 1.05, 0.68, 1.15);
  sideRockB.rotateY(-1.1);
  sideRockB.translate(0.76, -0.06, -0.34);
  parts.push(sideRockB);

  // 4. Sculpted thick snowdrift blanket draped across the crown of the primary outcrop
  const snowCap = new THREE.SphereGeometry(0.86, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.62);
  const sPos = snowCap.attributes.position;
  for (let i = 0; i < sPos.count; i++) {
    const x = sPos.getX(i);
    const y = sPos.getY(i);
    const z = sPos.getZ(i);
    const ang = Math.atan2(z, x);
    const driftWave = 1 + 0.14 * Math.sin(ang * 3 + 0.6) + 0.08 * Math.cos(ang * 5);
    sPos.setXYZ(i, x * driftWave * 1.06, y * 0.48, z * driftWave * 0.96);
  }
  snowCap.translate(-0.04, 0.72, 0.02);
  snowCap.computeVertexNormals();
  paintVertexColor(snowCap, (_x, _y, _z, _nx, ny) => {
    const top = THREE.MathUtils.clamp(ny * 0.7 + 0.45, 0.35, 1.0);
    return [
      THREE.MathUtils.lerp(0.75, 0.97, top),
      THREE.MathUtils.lerp(0.85, 0.99, top),
      THREE.MathUtils.lerp(0.95, 1.0, top),
    ];
  });
  parts.push(snowCap);

  // 5. Small snow cushion on the secondary flanking rock
  const sideSnow = new THREE.SphereGeometry(0.44, 7, 5, 0, Math.PI * 2, 0, Math.PI * 0.58);
  sideSnow.scale(1.08, 0.42, 0.9);
  sideSnow.translate(-0.8, 0.28, 0.42);
  paintVertexColor(sideSnow, () => [0.92, 0.97, 1.0]);
  parts.push(sideSnow);

  // 6. Delicate crystalline icicle teeth clinging to the overhanging snow eaves
  const icicleSpots = [
    { x: 0.42, y: 0.66, z: 0.58, len: 0.34, r: 0.05 },
    { x: 0.18, y: 0.68, z: 0.72, len: 0.26, r: 0.042 },
    { x: -0.34, y: 0.64, z: 0.68, len: 0.3, r: 0.045 },
  ];
  for (const ic of icicleSpots) {
    const cone = new THREE.ConeGeometry(ic.r, ic.len, 4);
    cone.rotateX(Math.PI); // point downward
    cone.translate(ic.x, ic.y - ic.len * 0.45, ic.z);
    paintVertexColor(cone, (_x, y) => {
      const tip = THREE.MathUtils.clamp((ic.y - y) / ic.len, 0, 1);
      return [
        THREE.MathUtils.lerp(0.86, 0.64, tip),
        THREE.MathUtils.lerp(0.95, 0.88, tip),
        THREE.MathUtils.lerp(1.0, 0.99, tip),
      ];
    });
    parts.push(cone);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Rustic Nordic timber trail lantern post (post + angled bracket + cap roof + snow tuft).
 */
export function createLanternPostStructureGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const woodColor = (y: number): [number, number, number] => {
    const t = THREE.MathUtils.clamp(y / 3.4, 0, 1);
    return [
      THREE.MathUtils.lerp(0.22, 0.34, t),
      THREE.MathUtils.lerp(0.16, 0.24, t),
      THREE.MathUtils.lerp(0.13, 0.19, t),
    ];
  };

  // Main upright timber pole
  const post = new THREE.CylinderGeometry(0.1, 0.14, 3.25, 6);
  post.translate(0, 1.62, 0);
  paintVertexColor(post, (_x, y) => woodColor(y));
  parts.push(post);

  // Horizontal hanging arm pointing toward river (+Z)
  const arm = new THREE.BoxGeometry(0.13, 0.13, 1.05);
  arm.translate(0, 3.05, 0.44);
  paintVertexColor(arm, (_x, y) => woodColor(y));
  parts.push(arm);

  // Diagonal wooden brace
  const brace = new THREE.BoxGeometry(0.1, 0.1, 0.72);
  brace.rotateX(-Math.PI / 4);
  brace.translate(0, 2.72, 0.26);
  paintVertexColor(brace, (_x, y) => woodColor(y));
  parts.push(brace);

  // Lantern iron roof cap
  const cap = new THREE.ConeGeometry(0.28, 0.22, 6);
  cap.translate(0, 2.78, 0.86);
  paintVertexColor(cap, () => [0.16, 0.2, 0.27]);
  parts.push(cap);

  // Lantern base plate
  const basePlate = new THREE.CylinderGeometry(0.16, 0.19, 0.08, 6);
  basePlate.translate(0, 2.34, 0.86);
  paintVertexColor(basePlate, () => [0.16, 0.2, 0.27]);
  parts.push(basePlate);

  // Little pillow of snow sitting on top of the post & lantern cap
  const postSnow = new THREE.SphereGeometry(0.16, 7, 5);
  postSnow.scale(1.1, 0.55, 1.1);
  postSnow.translate(0, 3.26, 0);
  paintVertexColor(postSnow, () => [0.92, 0.96, 1.0]);
  parts.push(postSnow);

  const capSnow = new THREE.ConeGeometry(0.24, 0.13, 6);
  capSnow.translate(0, 2.86, 0.86);
  paintVertexColor(capSnow, () => [0.92, 0.96, 1.0]);
  parts.push(capSnow);

  return mergeColoredGeometries(parts);
}

/**
 * Glowing warm amber glass lantern core hanging beneath the lantern cap.
 */
export function createLanternGlobeGeometry(): THREE.BufferGeometry {
  const globe = new THREE.CylinderGeometry(0.14, 0.11, 0.34, 6);
  globe.translate(0, 2.54, 0.86);
  return globe;
}

/**
 * Snow-dusted fallen frost log resting along the snowy riverbanks.
 */
export function createFallenLogGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const log = new THREE.CylinderGeometry(0.24, 0.31, 2.7, 7, 2);
  log.rotateZ(Math.PI / 2);
  log.translate(0, 0.24, 0);
  paintVertexColor(log, (_x, y, _z, _nx, ny) => {
    const snow = THREE.MathUtils.smoothstep(ny + y * 0.4, 0.45, 0.72);
    return [
      THREE.MathUtils.lerp(0.28, 0.92, snow),
      THREE.MathUtils.lerp(0.2, 0.96, snow),
      THREE.MathUtils.lerp(0.16, 1.0, snow),
    ];
  });
  parts.push(log);

  // Small snapped branch stub
  const stub = new THREE.CylinderGeometry(0.06, 0.11, 0.58, 5);
  stub.rotateZ(-0.55);
  stub.translate(0.45, 0.52, 0.08);
  paintVertexColor(stub, () => [0.29, 0.21, 0.17]);
  parts.push(stub);

  return mergeColoredGeometries(parts);
}

/**
 * Clustered snow-dusted winter shrub with woody twigs and frosted evergreen leaf tufts.
 */
export function createSnowShrubGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Small dark woody stems emerging from the snow
  for (let i = 0; i < 3; i++) {
    const az = i * 2.1 + 0.3;
    const stem = createBranchSegment(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(Math.cos(az) * 0.32, 0.36, Math.sin(az) * 0.32),
      0.04,
      0.018,
      4
    );
    paintVertexColor(stem, () => [0.24, 0.17, 0.13]);
    parts.push(stem);
  }

  const puffs = [
    { x: 0, y: 0.42, z: 0, r: 0.56 },
    { x: -0.4, y: 0.32, z: 0.18, r: 0.42 },
    { x: 0.42, y: 0.34, z: -0.14, r: 0.44 },
    { x: 0.08, y: 0.3, z: -0.36, r: 0.38 },
  ];

  for (const p of puffs) {
    const g = new THREE.IcosahedronGeometry(p.r, 1);
    g.scale(1.12, 0.76, 1.12);
    g.translate(p.x, p.y, p.z);
    paintVertexColor(g, (_x, y, _z, _nx, ny) => {
      const snow = THREE.MathUtils.smoothstep(ny + y * 0.35, 0.32, 0.62);
      // Deep alpine evergreen shadow underneath, soft frosty snow blanket on top
      return [
        THREE.MathUtils.lerp(0.11, 0.93, snow),
        THREE.MathUtils.lerp(0.28, 0.97, snow),
        THREE.MathUtils.lerp(0.26, 1.0, snow),
      ];
    });
    parts.push(g);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Jagged crystalline shore ice shelf jutting out along the riverbanks.
 */
export function createShoreIceShelfGeometry(): THREE.BufferGeometry {
  const shelf = new THREE.CylinderGeometry(1.35, 1.55, 0.18, 7, 1);
  const pos = shelf.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const jag = 1 + 0.24 * Math.sin(ang * 3 + 0.7) + 0.15 * Math.cos(ang * 5);
    pos.setXYZ(i, x * jag * 1.4, y, z * jag * 0.75);
  }
  shelf.translate(0, 0.04, 0);
  shelf.computeVertexNormals();

  return paintVertexColor(shelf, (_x, _y, z) => {
    const tip = THREE.MathUtils.clamp((z + 1.1) / 2.2, 0, 1);
    return [
      THREE.MathUtils.lerp(0.76, 0.94, tip),
      THREE.MathUtils.lerp(0.89, 0.98, tip),
      THREE.MathUtils.lerp(0.98, 1.0, tip),
    ];
  });
}
