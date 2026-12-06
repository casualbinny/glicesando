import * as THREE from 'three';

export type IceSurfaceKind = 'bass' | 'vocal' | 'treble' | 'chorus';

export interface ProceduralTextureSet {
  wakeTexture: THREE.CanvasTexture;
  snowTexture: THREE.CanvasTexture;
  particleTexture: THREE.CanvasTexture;
  scarfTexture: THREE.CanvasTexture;
  iceTextures: Record<IceSurfaceKind, THREE.CanvasTexture>;
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D canvas context for procedural texture.');
  }
  return [canvas, ctx];
}

export function createFrostWakeTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 256);
  ctx.clearRect(0, 0, 128, 256);

  // Single crisp centered skate-blade etched frost line (WakeMesh draws 2 ribbons when upright, 1 when tucked)
  const bladeGrad = ctx.createLinearGradient(16, 0, 112, 0);
  bladeGrad.addColorStop(0.0, 'rgba(210, 236, 255, 0.0)');
  bladeGrad.addColorStop(0.28, 'rgba(220, 240, 255, 0.28)');
  bladeGrad.addColorStop(0.45, 'rgba(245, 252, 255, 0.86)');
  bladeGrad.addColorStop(0.5, 'rgba(255, 255, 255, 1.0)');
  bladeGrad.addColorStop(0.55, 'rgba(245, 252, 255, 0.86)');
  bladeGrad.addColorStop(0.72, 'rgba(220, 240, 255, 0.28)');
  bladeGrad.addColorStop(1.0, 'rgba(210, 236, 255, 0.0)');
  ctx.fillStyle = bladeGrad;
  ctx.fillRect(16, 0, 96, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createIceSurfaceTexture(kind: IceSurfaceKind): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);

  const palettes: Record<
    IceSurfaceKind,
    { core: string; edge: string; accent: string; glow: string }
  > = {
    bass: {
      core: '#091a33',
      edge: '#1d4ed8',
      accent: 'rgba(147, 197, 253, 0.72)',
      glow: 'rgba(96, 165, 250, 0.35)',
    },
    vocal: {
      core: '#072235',
      edge: '#0891b2',
      accent: 'rgba(103, 232, 249, 0.78)',
      glow: 'rgba(34, 211, 238, 0.32)',
    },
    treble: {
      core: '#142033',
      edge: '#d97706',
      accent: 'rgba(253, 230, 138, 0.84)',
      glow: 'rgba(251, 191, 36, 0.3)',
    },
    chorus: {
      core: '#0a1f3a',
      edge: '#7dd3fc',
      accent: 'rgba(224, 242, 254, 0.75)',
      glow: 'rgba(186, 230, 253, 0.25)',
    },
  };

  const pal = palettes[kind];

  // Deep translucent black-ice base with luminous rim edges
  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, pal.edge);
  grad.addColorStop(0.08, pal.core);
  grad.addColorStop(0.5, '#071324');
  grad.addColorStop(0.92, pal.core);
  grad.addColorStop(1.0, pal.edge);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Micro frost fractures across the ice
  ctx.strokeStyle = pal.glow;
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 24; i++) {
    ctx.beginPath();
    let x = Math.random() * 256;
    let y = Math.random() * 256;
    ctx.moveTo(x, y);
    for (let s = 0; s < 3; s++) {
      x += (Math.random() - 0.5) * 44;
      y += (Math.random() - 0.5) * 44;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  if (kind === 'bass') {
    // Frost chevron forward impulses
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 4;
    for (let y = 32; y < 256; y += 64) {
      ctx.beginPath();
      ctx.moveTo(48, y + 26);
      ctx.lineTo(128, y);
      ctx.lineTo(208, y + 26);
      ctx.stroke();
    }
  } else if (kind === 'vocal') {
    // Flowing longitudinal glacier-cyan lines
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2.5;
    for (const x of [32, 92, 164, 224]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 256);
      ctx.stroke();
    }
  } else if (kind === 'treble') {
    // Crystalline diamond facets
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2.5;
    for (let y = 40; y < 256; y += 84) {
      ctx.beginPath();
      ctx.moveTo(128, y - 22);
      ctx.lineTo(164, y);
      ctx.lineTo(128, y + 22);
      ctx.lineTo(92, y);
      ctx.closePath();
      ctx.stroke();
    }
  } else {
    // Mirror-sheen arctic streaks
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    for (let i = 0; i < 14; i++) {
      const x = 16 + i * 17;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 8, 256);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createSnowGroundTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  // Crisp powdery snowy white base matching the snow pillows on trees, rocks & lamps
  ctx.fillStyle = '#f6f9ff';
  ctx.fillRect(0, 0, 256, 256);

  // Soft wind-swept snowdrift ripples
  for (let i = 0; i < 18; i++) {
    const y = (i / 18) * 256;
    const grad = ctx.createLinearGradient(0, y, 0, y + 14);
    grad.addColorStop(0.0, 'rgba(220, 232, 248, 0.0)');
    grad.addColorStop(0.5, 'rgba(214, 228, 246, 0.14)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, y, 256, 14);
  }

  // Subtle crystalline snow sparkles
  for (let i = 0; i < 1600; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const bright = Math.random() > 0.35;
    ctx.fillStyle = bright ? 'rgba(255,255,255,0.45)' : 'rgba(208,224,244,0.14)';
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createParticleGlowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(64, 64);
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.35, 'rgba(210, 238, 255, 0.85)');
  grad.addColorStop(1, 'rgba(160, 215, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createKnitScarfTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 256);

  // Neutral bright knit base so material.color cleanly tints each skater's signature scarf color
  ctx.fillStyle = '#dce6f0';
  ctx.fillRect(0, 0, 128, 256);

  // Chunky ribbed cable-knit vertical wales (matching the Stitch portraits!)
  for (let x = 0; x < 128; x += 8) {
    ctx.fillStyle = x % 16 === 0 ? 'rgba(255, 255, 255, 0.24)' : 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(x, 0, 4, 256);
  }

  // Knit V-stitch chevron weave grain
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.lineWidth = 1.6;
  for (let y = 4; y < 256; y += 8) {
    for (let x = 4; x < 128; x += 12) {
      ctx.beginPath();
      ctx.moveTo(x - 4, y - 3);
      ctx.lineTo(x, y + 2);
      ctx.lineTo(x + 4, y - 3);
      ctx.stroke();
    }
  }

  // Crisp Nordic contrast stripes near the tail end
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 174, 128, 16);
  ctx.fillRect(0, 214, 128, 11);

  ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
  ctx.fillRect(0, 192, 128, 20);

  // Woven Nordic diamond stitches across the dark accent band
  ctx.fillStyle = '#ffffff';
  for (let x = 8; x < 128; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 196);
    ctx.lineTo(x + 5, 202);
    ctx.lineTo(x, 208);
    ctx.lineTo(x - 5, 202);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextureSet(): ProceduralTextureSet {
  return {
    wakeTexture: createFrostWakeTexture(),
    snowTexture: createSnowGroundTexture(),
    particleTexture: createParticleGlowTexture(),
    scarfTexture: createKnitScarfTexture(),
    iceTextures: {
      bass: createIceSurfaceTexture('bass'),
      vocal: createIceSurfaceTexture('vocal'),
      treble: createIceSurfaceTexture('treble'),
      chorus: createIceSurfaceTexture('chorus'),
    },
  };
}
