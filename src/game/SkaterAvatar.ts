import * as THREE from 'three';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import { getCachedRiggedAnimal, loadRiggedAnimal } from '../world/ModelLibrary';
import { BladeWorldPositions } from '../world/WakeMesh';
import { SplineSample } from '../world/RiverSpline';
import { AnimalRigInstance, SkateFitProfile } from './AnimalRig';
import { SkaterAnimator } from './SkaterAnimator';
import { REGULAR_STANCE_HALF_WIDTH, SkaterState } from './SkaterController';

export type AnimalKind =
  | 'penguin'
  | 'polar_bear'
  | 'seal'
  | 'reindeer'
  | 'arctic_fox'
  | 'arctic_wolf'
  | 'arctic_bunny'
  | 'arctic_owl';

export interface AnimalOption {
  id: AnimalKind;
  label: string;
}

export const ANIMAL_OPTIONS: readonly AnimalOption[] = [
  { id: 'penguin', label: 'Penguin' },
  { id: 'polar_bear', label: 'Polar Bear' },
  { id: 'seal', label: 'Seal' },
  { id: 'reindeer', label: 'Reindeer' },
  { id: 'arctic_fox', label: 'Arctic Fox' },
  { id: 'arctic_wolf', label: 'Arctic Wolf' },
  { id: 'arctic_bunny', label: 'Arctic Bunny' },
  { id: 'arctic_owl', label: 'Arctic Owl' },
] as const;

/** Signature scarf palette per skater matching the Stitch portraits */
const ANIMAL_SCARF_THEME: Record<
  AnimalKind,
  { colorHex: number; emissiveHex: number; fringeHex: number }
> = {
  penguin: { colorHex: 0x5ab7eb, emissiveHex: 0x154d75, fringeHex: 0xc2e7ff },
  polar_bear: { colorHex: 0xd92642, emissiveHex: 0x5c0a1b, fringeHex: 0xff8a9d },
  seal: { colorHex: 0x2f8791, emissiveHex: 0x0e3d45, fringeHex: 0xa2dce2 },
  reindeer: { colorHex: 0xc23344, emissiveHex: 0x52101a, fringeHex: 0xf7a8b4 },
  arctic_fox: { colorHex: 0x58b5ee, emissiveHex: 0x144e78, fringeHex: 0xd0eeff },
  arctic_wolf: { colorHex: 0xcf243f, emissiveHex: 0x590b1a, fringeHex: 0xff94a6 },
  arctic_bunny: { colorHex: 0x7ab9e4, emissiveHex: 0x1c4f78, fringeHex: 0xdcf1ff },
  arctic_owl: { colorHex: 0x4c7699, emissiveHex: 0x16314a, fringeHex: 0xb7d5ec },
};

interface SprayParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  r: number;
  g: number;
  b: number;
}

const MAX_SPRAY_PARTICLES = 360;
const MAX_SHIELD_FIRE_PARTICLES = 180;
const SCARF_SEGMENTS = 14;

interface ShieldFireParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  r: number;
  g: number;
  b: number;
}

interface ScarfRibbonRig {
  geo: THREE.BufferGeometry;
  positions: Float32Array;
  origin: THREE.Vector3;
  length: number;
  baseWidth: number;
  tipWidth: number;
  phaseOffset: number;
  droopBias: number;
  sideOffset: number;
  tasselGroup: THREE.Group;
}

let sharedContactShadowTexture: THREE.CanvasTexture | null = null;
function getContactShadowTexture(): THREE.CanvasTexture {
  if (sharedContactShadowTexture) return sharedContactShadowTexture;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size * 0.5,
      size * 0.5,
      4,
      size * 0.5,
      size * 0.5,
      size * 0.5
    );
    grad.addColorStop(0.0, 'rgba(6, 12, 26, 0.72)');
    grad.addColorStop(0.45, 'rgba(8, 16, 34, 0.42)');
    grad.addColorStop(0.8, 'rgba(10, 20, 40, 0.12)');
    grad.addColorStop(1.0, 'rgba(10, 20, 40, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  sharedContactShadowTexture = tex;
  return tex;
}

export class SkaterAvatar {
  readonly root = new THREE.Group();

  private readonly bodyRig = new THREE.Group();
  private readonly spinRig = new THREE.Group();
  private readonly modelHost = new THREE.Group();

  // Soft ice contact shadow grounding the skater onto the frozen river
  private readonly contactShadowMesh: THREE.Mesh;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;

  // Animated accents on the currently selected animal
  private scarfRibbons: ScarfRibbonRig[] = [];
  private tailPivot: THREE.Object3D | null = null;
  private leftWingPivot: THREE.Object3D | null = null;
  private rightWingPivot: THREE.Object3D | null = null;
  private leftFootRig: THREE.Group | null = null;
  private rightFootRig: THREE.Group | null = null;
  private headGroup: THREE.Object3D | null = null;
  private animalRig: AnimalRigInstance | null = null;
  private readonly skaterAnimator = new SkaterAnimator();
  private skateDisposables: Array<{ dispose(): void }> = [];
  private glbMaterials: THREE.MeshPhysicalMaterial[] = [];
  private modelLoadVersion = 0;
  private isLoadingModel = false;
  private pendingShowcaseTwizzle = false;
  private animalKind: AnimalKind = 'penguin';

  // Trick aura (single-color ring + 7-color ultimate prism vortex)
  private readonly trickAuraGroup = new THREE.Group();
  private readonly trickRingMat: THREE.MeshBasicMaterial;
  private readonly trickRingMesh: THREE.Mesh;
  private readonly rainbowNodes: THREE.Mesh[] = [];

  // Invincible shield base fire halo + rising fire aura particles
  private readonly shieldRingMat: THREE.MeshBasicMaterial;
  private readonly shieldRingMesh: THREE.Mesh;
  private readonly shieldFirePositions: Float32Array;
  private readonly shieldFireColors: Float32Array;
  private readonly shieldFireGeo: THREE.BufferGeometry;
  private readonly shieldFirePoints: THREE.Points;
  private readonly shieldFirePool: ShieldFireParticle[] = [];
  private shieldFireCursor = 0;

  // Peloton wake drafting slipstream shoulder trails
  private readonly slipstreamGroup = new THREE.Group();
  private readonly slipstreamMat: THREE.MeshBasicMaterial;
  private readonly slipstreamStrips: THREE.Mesh[] = [];
  private slipstreamBlend = 0;

  // Optional multiplayer nameplate sprite & scarf tint override
  private nameplateSprite: THREE.Sprite | null = null;
  private accentEmissiveHex = 0x154d75;
  private customAccentColorHex: number | null = null;

  // Spray & combo smokey trail particles
  private readonly sprayPositions: Float32Array;
  private readonly sprayColors: Float32Array;
  private readonly sprayGeo: THREE.BufferGeometry;
  private readonly sprayPoints: THREE.Points;
  private readonly sprayPool: SprayParticle[] = [];
  private sprayCursor = 0;
  private readonly scratchColor = new THREE.Color();
  private readonly rainbowColors = RAINBOW_BANDS.map((b) => new THREE.Color(b.hex));

  // Showcase twizzle (graceful 360° gliding turn with front-facing glide beat on animal select)
  private showcaseTwizzleTimer = 0;
  private showcaseTwizzleDuration = 2.35;
  private showcaseTwizzleDir: 1 | -1 = 1;

  private readonly worldPos = new THREE.Vector3();
  private readonly leftBladeWorldPos = new THREE.Vector3();
  private readonly rightBladeWorldPos = new THREE.Vector3();
  private readonly bladePositions: BladeWorldPositions = {
    lx: 0,
    lz: 0,
    rx: 0,
    rz: 0,
  };
  private lastGroundedTrickAirborne = false;

  // Shared high-craft stylized PBR materials
  private readonly matBlade = new THREE.MeshStandardMaterial({
    color: 0xf4faff,
    emissive: 0x4b6c90,
    emissiveIntensity: 0.34,
    roughness: 0.14,
    metalness: 0.55,
  });
  private readonly matBootSole = new THREE.MeshStandardMaterial({
    color: 0x151b26,
    roughness: 0.65,
    metalness: 0.12,
    flatShading: true,
  });
  private readonly matBootLace = new THREE.MeshStandardMaterial({
    color: 0xe6f1fc,
    roughness: 0.72,
    metalness: 0.0,
  });
  private readonly matGlossyEye = new THREE.MeshPhysicalMaterial({
    color: 0x0b1020,
    roughness: 0.05,
    metalness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
  });
  private readonly matEyeSparkle = new THREE.MeshBasicMaterial({
    color: 0xffffff,
  });
  private readonly matBlush = new THREE.MeshStandardMaterial({
    color: 0xff8ea8,
    roughness: 0.85,
    metalness: 0.0,
    flatShading: true,
  });
  private readonly matBootCuff = new THREE.MeshPhysicalMaterial({
    color: 0xf4f9ff,
    roughness: 0.84,
    sheen: 0.75,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color(0xe0f2fe),
    flatShading: true,
  });
  private readonly matScarf: THREE.MeshPhysicalMaterial;
  private readonly matScarfFringe: THREE.MeshPhysicalMaterial;

  constructor(
    particleTexture: THREE.CanvasTexture,
    scarfTexture: THREE.CanvasTexture,
    scene: THREE.Scene,
    initialAnimal: AnimalKind = 'penguin'
  ) {
    this.matScarf = new THREE.MeshPhysicalMaterial({
      map: scarfTexture,
      color: ANIMAL_SCARF_THEME.penguin.colorHex,
      emissive: ANIMAL_SCARF_THEME.penguin.emissiveHex,
      emissiveIntensity: 0.24,
      roughness: 0.78,
      metalness: 0.0,
      sheen: 0.9,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color(0xd8f3ff),
      side: THREE.DoubleSide,
    });
    this.matScarfFringe = new THREE.MeshPhysicalMaterial({
      color: ANIMAL_SCARF_THEME.penguin.fringeHex,
      roughness: 0.86,
      sheen: 0.75,
      sheenRoughness: 0.5,
      sheenColor: new THREE.Color(0xbce8ff),
      flatShading: true,
    });

    // Grounding soft contact shadow projected on the ice
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const shadowGeo = new THREE.PlaneGeometry(1.45, 1.85);
    shadowGeo.rotateX(-Math.PI / 2);
    this.contactShadowMesh = new THREE.Mesh(shadowGeo, this.contactShadowMat);
    this.contactShadowMesh.position.set(0, 0.012, 0.06);
    this.root.add(this.contactShadowMesh);

    this.root.add(this.bodyRig);
    this.bodyRig.add(this.spinRig);
    this.spinRig.add(this.modelHost);

    // Figure-skating & Ultimate aura ring + 7 orbiting prism crystals
    const ringGeo = new THREE.TorusGeometry(1.25, 0.055, 8, 36);
    ringGeo.rotateX(Math.PI / 2);
    this.trickRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.trickRingMesh = new THREE.Mesh(ringGeo, this.trickRingMat);
    this.trickRingMesh.position.y = 0.75;
    this.trickAuraGroup.add(this.trickRingMesh);

    const crystalGeo = new THREE.OctahedronGeometry(0.18, 0);
    for (let i = 0; i < 7; i++) {
      const m = new THREE.Mesh(
        crystalGeo,
        new THREE.MeshBasicMaterial({
          color: RAINBOW_BANDS[i].hex,
          transparent: true,
          opacity: 0.95,
        })
      );
      this.trickAuraGroup.add(m);
      this.rainbowNodes.push(m);
    }
    this.trickAuraGroup.visible = false;
    this.bodyRig.add(this.trickAuraGroup);

    // Invincible shield pulsing fire ring around skater base
    const shieldGeo = new THREE.RingGeometry(0.68, 1.05, 32);
    shieldGeo.rotateX(-Math.PI / 2);
    this.shieldRingMat = new THREE.MeshBasicMaterial({
      color: 0xffaa44,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.shieldRingMesh = new THREE.Mesh(shieldGeo, this.shieldRingMat);
    this.shieldRingMesh.position.y = 0.08;
    this.shieldRingMesh.visible = false;
    this.root.add(this.shieldRingMesh);

    this.setAnimal(initialAnimal);
    scene.add(this.root);

    // Rising fire aura particles for invincible state
    this.shieldFirePositions = new Float32Array(MAX_SHIELD_FIRE_PARTICLES * 3);
    this.shieldFireColors = new Float32Array(MAX_SHIELD_FIRE_PARTICLES * 3);
    for (let i = 0; i < MAX_SHIELD_FIRE_PARTICLES; i++) {
      this.shieldFirePool.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 0.45,
        r: 1,
        g: 0.6,
        b: 0.2,
      });
      this.shieldFirePositions[i * 3 + 1] = -999;
    }
    this.shieldFireGeo = new THREE.BufferGeometry();
    this.shieldFireGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.shieldFirePositions, 3)
    );
    this.shieldFireGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(this.shieldFireColors, 3)
    );
    const shieldFireMat = new THREE.PointsMaterial({
      map: particleTexture,
      vertexColors: true,
      size: 0.72,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const shieldFirePoints = new THREE.Points(this.shieldFireGeo, shieldFireMat);
    shieldFirePoints.frustumCulled = false;
    this.shieldFirePoints = shieldFirePoints;
    scene.add(shieldFirePoints);

    // Subtle icy blue slipstream ribbons flowing past shoulders when drafting
    this.slipstreamMat = new THREE.MeshBasicMaterial({
      color: 0x7bd1fa,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const stripGeo = new THREE.PlaneGeometry(0.11, 1.55, 1, 6);
    stripGeo.rotateX(Math.PI / 2);
    stripGeo.translate(0, 0, 0.85);
    for (const side of [-1, 1]) {
      const upper = new THREE.Mesh(stripGeo, this.slipstreamMat);
      upper.position.set(side * 0.44, 0.92, 0.02);
      upper.rotation.z = side * 0.35;
      this.slipstreamGroup.add(upper);
      this.slipstreamStrips.push(upper);

      const outer = new THREE.Mesh(stripGeo, this.slipstreamMat);
      outer.position.set(side * 0.56, 0.68, 0.14);
      outer.scale.set(0.75, 1, 0.82);
      outer.rotation.z = side * 0.55;
      this.slipstreamGroup.add(outer);
      this.slipstreamStrips.push(outer);
    }
    this.slipstreamGroup.visible = false;
    this.bodyRig.add(this.slipstreamGroup);

    // Ice-shaving crystalline spray + colored combo trail particles
    this.sprayPositions = new Float32Array(MAX_SPRAY_PARTICLES * 3);
    this.sprayColors = new Float32Array(MAX_SPRAY_PARTICLES * 3);
    for (let i = 0; i < MAX_SPRAY_PARTICLES; i++) {
      this.sprayPool.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 0.5,
        r: 0.9,
        g: 0.96,
        b: 1,
      });
      this.sprayPositions[i * 3 + 1] = -999;
    }

    this.sprayGeo = new THREE.BufferGeometry();
    this.sprayGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.sprayPositions, 3)
    );
    this.sprayGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(this.sprayColors, 3)
    );

    const sprayMat = new THREE.PointsMaterial({
      map: particleTexture,
      vertexColors: true,
      size: 0.44,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(this.sprayGeo, sprayMat);
    points.frustumCulled = false;
    this.sprayPoints = points;
    scene.add(points);
  }

  private applyScarfTheme(kind: AnimalKind): void {
    if (this.customAccentColorHex !== null) {
      this.matScarf.color.setHex(this.customAccentColorHex);
      this.matScarf.emissive.setHex(this.accentEmissiveHex);
      this.matScarf.emissiveIntensity = 0.34;
      this.matScarfFringe.color
        .setHex(this.customAccentColorHex)
        .lerp(new THREE.Color(0xffffff), 0.45);
      return;
    }
    const theme = ANIMAL_SCARF_THEME[kind];
    this.accentEmissiveHex = theme.emissiveHex;
    this.matScarf.color.setHex(theme.colorHex);
    this.matScarf.emissive.setHex(theme.emissiveHex);
    this.matScarf.emissiveIntensity = 0.24;
    this.matScarfFringe.color.setHex(theme.fringeHex);
  }

  setAccentColor(cssColor: string): void {
    const c = new THREE.Color(cssColor);
    this.customAccentColorHex = c.getHex();
    this.accentEmissiveHex = c.clone().multiplyScalar(0.45).getHex();
    this.applyScarfTheme(this.animalKind);
  }

  setNameplate(name: string, accentColor = '#7BD1FA'): void {
    if (this.nameplateSprite) {
      this.root.remove(this.nameplateSprite);
      (this.nameplateSprite.material as THREE.SpriteMaterial).map?.dispose();
      (this.nameplateSprite.material as THREE.SpriteMaterial).dispose();
      this.nameplateSprite = null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const padX = 18;
    ctx.font = '700 22px "Plus Jakarta Sans", Inter, sans-serif';
    const text = name.slice(0, 18);
    const metrics = ctx.measureText(text);
    const pillW = Math.min(244, Math.max(88, metrics.width + padX * 2 + 22));
    const pillH = 42;
    const x = (canvas.width - pillW) * 0.5;
    const y = (canvas.height - pillH) * 0.5;

    // Crimson Slalom Carved Slate plate
    ctx.fillStyle = 'rgba(30, 32, 37, 0.92)';
    ctx.beginPath();
    ctx.roundRect(x, y, pillW, pillH, 21);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = accentColor;
    ctx.stroke();

    // Accent dot
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.arc(x + 18, y + pillH * 0.5, 5.5, 0, Math.PI * 2);
    ctx.fill();

    // Name text
    ctx.fillStyle = '#E2E2E9';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, x + 31, y + pillH * 0.5 + 1);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(0, 2.25, 0);
    sprite.scale.set(2.3, 0.58, 1);
    this.root.add(sprite);
    this.nameplateSprite = sprite;
  }

  dispose(scene: THREE.Scene): void {
    this.disposeCurrentModel();
    scene.remove(this.root);
    scene.remove(this.sprayPoints);
    scene.remove(this.shieldFirePoints);
    this.sprayGeo.dispose();
    this.shieldFireGeo.dispose();
    this.contactShadowMesh.geometry.dispose();
    this.contactShadowMat.dispose();
    if (this.nameplateSprite) {
      (this.nameplateSprite.material as THREE.SpriteMaterial).map?.dispose();
      (this.nameplateSprite.material as THREE.SpriteMaterial).dispose();
      this.nameplateSprite = null;
    }
  }

  getAnimal(): AnimalKind {
    return this.animalKind;
  }

  setAnimal(kind: AnimalKind): void {
    this.animalKind = kind;
    const loadVersion = ++this.modelLoadVersion;
    this.applyScarfTheme(kind);

    // Synchronous fast path: if the GLB template is already cached, swap immediately with zero flash
    const cachedRig = getCachedRiggedAnimal(kind, true);
    if (cachedRig) {
      this.isLoadingModel = false;
      this.mountRiggedSkater(cachedRig);
      return;
    }

    // Keep any already-mounted GLB visible while the newly requested GLB streams in
    // (never flash the old procedural low-poly placeholder before the GLB loads).
    this.isLoadingModel = true;
    if (this.modelHost.children.length === 0) {
      this.contactShadowMesh.visible = false;
    }

    void loadRiggedAnimal(kind, true).then((rig) => {
      if (this.modelLoadVersion !== loadVersion) {
        rig?.dispose();
        return;
      }
      this.isLoadingModel = false;
      if (rig) {
        this.mountRiggedSkater(rig);
      } else {
        // Fallback to procedural geometry only if GLB loading actually fails
        this.mountProceduralFallback(kind);
      }
      if (this.pendingShowcaseTwizzle) {
        this.pendingShowcaseTwizzle = false;
        this.triggerShowcaseTwizzle();
      }
    });
  }

  private mountProceduralFallback(kind: AnimalKind): void {
    this.disposeCurrentModel();
    this.modelHost.clear();
    this.scarfRibbons = [];
    this.tailPivot = null;
    this.leftWingPivot = null;
    this.rightWingPivot = null;
    this.leftFootRig = null;
    this.rightFootRig = null;
    this.headGroup = null;
    this.animalRig = null;
    this.skaterAnimator.reset();
    this.glbMaterials = [];

    switch (kind) {
      case 'penguin':
        this.buildPenguin();
        break;
      case 'polar_bear':
        this.buildPolarBear();
        break;
      case 'seal':
        this.buildSeal();
        break;
      case 'reindeer':
        this.buildReindeer();
        break;
      case 'arctic_fox':
        this.buildArcticFox();
        break;
      case 'arctic_wolf':
        this.buildArcticWolf();
        break;
      case 'arctic_bunny':
        this.buildArcticBunny();
        break;
      case 'arctic_owl':
        this.buildArcticOwl();
        break;
    }
    this.contactShadowMesh.visible = true;
  }

  /**
   * Builds a high-craft sculpted winter ice skate boot (contoured lathe ankle, rounded
   * leather vamp, stitched heel, criss-cross X-laces, plush fur collar) + gleaming curved
   * steel blade, scaled in world meters for mounting onto a sole-level skate socket.
   */
  private buildFittedSkateAssembly(skate: SkateFitProfile): {
    assembly: THREE.Group;
    bladeTracker: THREE.Group;
  } {
    const assembly = new THREE.Group();
    const len = skate.bladeLength;
    const halfL = len * 0.5;

    // Gleaming curved figure/speed steel blade resting flush on y = 0
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(-halfL, 0.0);
    bladeShape.lineTo(halfL - 0.09, 0.0);
    bladeShape.quadraticCurveTo(halfL + 0.035, 0.014, halfL + 0.072, 0.118);
    bladeShape.lineTo(halfL + 0.022, 0.132);
    bladeShape.quadraticCurveTo(halfL - 0.03, 0.058, halfL - 0.11, 0.058);
    bladeShape.lineTo(-halfL + 0.035, 0.058);
    bladeShape.quadraticCurveTo(-halfL - 0.018, 0.058, -halfL, 0.0);

    const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.026,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    bladeGeo.rotateY(Math.PI / 2);
    bladeGeo.translate(-0.013, 0.0, 0);
    this.skateDisposables.push(bladeGeo);

    const bladeMesh = new THREE.Mesh(bladeGeo, this.matBlade);
    assembly.add(bladeMesh);

    // Tapered chrome chassis stanchions
    const postGeo = new THREE.CylinderGeometry(0.022, 0.015, 0.076, 10);
    this.skateDisposables.push(postGeo);
    const postOffsets =
      skate.bootZOffsets.length > 1
        ? [-len * 0.36, -len * 0.12, len * 0.12, len * 0.36]
        : [-len * 0.21, len * 0.21];
    for (const zOff of postOffsets) {
      const post = new THREE.Mesh(postGeo, this.matBlade);
      post.position.set(0, 0.088, zOff);
      assembly.add(post);
    }

    if (skate.bladeOnly) {
      // GLB already wears sculpted boots (e.g. arctic_owl); mount a sleek mounting plate + blade only
      const plateGeo = new THREE.CylinderGeometry(0.086 * skate.bootScale, 0.09 * skate.bootScale, 0.028, 16);
      plateGeo.scale(0.86, 1, 1.5);
      const plateMat = new THREE.MeshStandardMaterial({
        color: 0x222938,
        roughness: 0.55,
        metalness: 0.14,
      });
      this.skateDisposables.push(plateGeo, plateMat);
      const plate = new THREE.Mesh(plateGeo, plateMat);
      plate.position.set(0, 0.115, -0.01);
      assembly.add(plate);

      const bladeTracker = new THREE.Group();
      bladeTracker.position.set(0, 0, 0);
      assembly.add(bladeTracker);
      return { assembly, bladeTracker };
    }

    // Soft winter-suede boot & plush shearling cuff matching the animal's palette
    const bootMat = new THREE.MeshPhysicalMaterial({
      color: skate.bootHex,
      roughness: 0.54,
      metalness: 0.04,
      sheen: 0.65,
      sheenRoughness: 0.5,
      sheenColor: new THREE.Color(0xdcf2ff),
    });
    const soleMat = new THREE.MeshStandardMaterial({
      color: 0x222938,
      roughness: 0.58,
      metalness: 0.12,
    });
    const cuffMat = new THREE.MeshPhysicalMaterial({
      color: skate.cuffHex,
      roughness: 0.88,
      metalness: 0.0,
      sheen: 0.9,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color(0xf0f9ff),
    });
    const eyeletMat = new THREE.MeshStandardMaterial({
      color: 0xe6c87a,
      roughness: 0.3,
      metalness: 0.72,
    });
    this.skateDisposables.push(bootMat, soleMat, cuffMat, eyeletMat);

    const bs = skate.bootScale;

    // Rounded contoured sole plate (Capsule-like extruded shape)
    const soleGeo = new THREE.CylinderGeometry(0.092 * bs, 0.098 * bs, 0.036, 16);
    soleGeo.scale(0.88, 1, 1.55);

    // Contoured tapered ankle shaft via LatheGeometry (sleek curve instead of stiff cylinder)
    const shaftPts = [
      new THREE.Vector2(0.095 * bs, 0.0),
      new THREE.Vector2(0.086 * bs, 0.055 * bs),
      new THREE.Vector2(0.092 * bs, 0.115 * bs),
      new THREE.Vector2(0.102 * bs, 0.145 * bs),
    ];
    const shaftGeo = new THREE.LatheGeometry(shaftPts, 16);
    const toeGeo = new THREE.SphereGeometry(0.086 * bs, 16, 12);
    const heelGeo = new THREE.SphereGeometry(0.072 * bs, 12, 10);
    const laceGeo = new THREE.BoxGeometry(0.072 * bs, 0.011, 0.012);
    const eyeletGeo = new THREE.SphereGeometry(0.008 * bs, 6, 6);
    const cuffGeo = new THREE.TorusGeometry(0.092 * bs, 0.028 * bs, 10, 18);
    this.skateDisposables.push(
      soleGeo,
      shaftGeo,
      toeGeo,
      heelGeo,
      laceGeo,
      eyeletGeo,
      cuffGeo
    );

    for (const bz of skate.bootZOffsets) {
      const bootGroup = new THREE.Group();
      bootGroup.position.set(0, 0, bz);

      const sole = new THREE.Mesh(soleGeo, soleMat);
      sole.position.set(0, 0.122, -0.02 * bs);
      bootGroup.add(sole);

      const shaft = new THREE.Mesh(shaftGeo, bootMat);
      shaft.position.set(0, 0.132, 0.015 * bs);
      bootGroup.add(shaft);

      const toe = new THREE.Mesh(toeGeo, bootMat);
      toe.scale.set(0.9, 0.68, 1.42);
      toe.position.set(0, 0.168, -0.078 * bs);
      bootGroup.add(toe);

      const heel = new THREE.Mesh(heelGeo, bootMat);
      heel.scale.set(0.96, 0.78, 0.9);
      heel.position.set(0, 0.165, 0.068 * bs);
      bootGroup.add(heel);

      // Criss-cross X-laces & tiny brass eyelets down the vamp
      for (let l = 0; l < 3; l++) {
        const ly = 0.188 + l * 0.024 * bs;
        const lz = (-0.066 - (2 - l) * 0.015) * bs;
        for (const diag of [-0.34, 0.34]) {
          const lace = new THREE.Mesh(laceGeo, this.matBootLace);
          lace.position.set(0, ly, lz);
          lace.rotation.z = diag;
          bootGroup.add(lace);
        }
        for (const side of [-1, 1]) {
          const eye = new THREE.Mesh(eyeletGeo, eyeletMat);
          eye.position.set(side * 0.036 * bs, ly, lz + 0.004);
          bootGroup.add(eye);
        }
      }

      // Soft shearling fur collar cuff hiding the ankle-to-boot seam cleanly
      const cuff = new THREE.Mesh(cuffGeo, cuffMat);
      cuff.rotation.x = Math.PI / 2;
      cuff.scale.set(1.0, 1.06, 0.88);
      cuff.position.set(0, 0.268, 0.012 * bs);
      bootGroup.add(cuff);

      assembly.add(bootGroup);
    }

    const bladeTracker = new THREE.Group();
    bladeTracker.position.set(0, 0, 0);
    assembly.add(bladeTracker);

    return { assembly, bladeTracker };
  }

  private mountRiggedSkater(rig: AnimalRigInstance): void {
    this.disposeCurrentModel();
    this.modelHost.clear();
    this.scarfRibbons = [];
    this.tailPivot = null;
    this.leftWingPivot = null;
    this.rightWingPivot = null;
    this.headGroup = null;
    this.animalRig = rig;
    this.glbMaterials = rig.materials;
    this.skaterAnimator.reset();

    const { profile, sockets } = rig;
    const invScale = 1 / profile.worldScale;
    const skateOffsetY = -profile.skate.modelLiftY * invScale;

    if (profile.hasBuiltInSkates) {
      // Seal GLB already has laced skates; attach blade trackers directly to sole sockets
      const leftTracker = new THREE.Group();
      leftTracker.position.set(0, skateOffsetY, 0);
      sockets.leftSkate.add(leftTracker);

      const rightTracker = new THREE.Group();
      rightTracker.position.set(0, skateOffsetY, 0);
      sockets.rightSkate.add(rightTracker);

      this.leftFootRig = leftTracker;
      this.rightFootRig = rightTracker;
    } else {
      const leftSkate = this.buildFittedSkateAssembly(profile.skate);
      leftSkate.assembly.position.set(0, skateOffsetY, 0);
      leftSkate.assembly.scale.setScalar(invScale);
      sockets.leftSkate.add(leftSkate.assembly);

      const rightSkate = this.buildFittedSkateAssembly(profile.skate);
      rightSkate.assembly.position.set(0, skateOffsetY, 0);
      rightSkate.assembly.scale.setScalar(invScale);
      sockets.rightSkate.add(rightSkate.assembly);

      this.leftFootRig = leftSkate.bladeTracker;
      this.rightFootRig = rightSkate.bladeTracker;
    }

    this.modelHost.add(rig.root);
    this.contactShadowMesh.visible = true;
  }

  private disposeCurrentModel(): void {
    for (const r of this.scarfRibbons) {
      r.geo.dispose();
    }
    for (const d of this.skateDisposables) {
      d.dispose();
    }
    this.skateDisposables = [];
    if (this.animalRig) {
      this.animalRig.dispose();
      this.animalRig = null;
    }
    this.glbMaterials = [];
  }

  /**
   * Stylized low-poly faceted winter fur / plumage PBR material matching the Stitch renders:
   * crisp flat facets catching cool moonlight & subtle sheen without looking plastic.
   */
  private createFacetedFurMat(
    colorHex: number,
    sheenHex = 0xcfe8ff,
    roughness = 0.68
  ): THREE.MeshPhysicalMaterial {
    return new THREE.MeshPhysicalMaterial({
      color: colorHex,
      roughness,
      metalness: 0.02,
      sheen: 0.65,
      sheenRoughness: 0.52,
      sheenColor: new THREE.Color(sheenHex),
      flatShading: true,
    });
  }

  /**
   * Detailed curved chrome speed/figure skate blades + optional sculpted laced boots
   * with dark sole plates, crisp lace bars, and cozy ankle cuffs.
   */
  private addCurvedSkates(
    length = 0.68,
    includeBoots = false,
    bootHex = 0x9e1c30,
    bootPositionsZ: readonly number[] = [0]
  ): { leftRig: THREE.Group; rightRig: THREE.Group } {
    const halfL = length * 0.5;
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(-halfL, 0.015);
    bladeShape.lineTo(halfL - 0.1, 0.015);
    bladeShape.quadraticCurveTo(halfL + 0.04, 0.025, halfL + 0.075, 0.135);
    bladeShape.lineTo(halfL + 0.02, 0.145);
    bladeShape.quadraticCurveTo(halfL - 0.03, 0.072, halfL - 0.12, 0.072);
    bladeShape.lineTo(-halfL + 0.04, 0.072);
    bladeShape.quadraticCurveTo(-halfL - 0.02, 0.072, -halfL, 0.015);

    const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.038,
      bevelEnabled: false,
    });
    bladeGeo.rotateY(Math.PI / 2);
    bladeGeo.translate(-0.019, 0.0, 0);

    const bootMat = includeBoots
      ? this.createFacetedFurMat(bootHex, 0xa8d8ff, 0.44)
      : null;

    const buildOneSide = (xPos: number): THREE.Group => {
      const rig = new THREE.Group();
      rig.position.set(xPos, 0, 0);

      const blade = new THREE.Mesh(bladeGeo, this.matBlade);
      rig.add(blade);

      for (const zOff of [-length * 0.25, length * 0.25]) {
        const post = new THREE.Mesh(
          new THREE.CylinderGeometry(0.02, 0.024, 0.085, 6),
          this.matBlade
        );
        post.position.set(0, 0.095, zOff);
        rig.add(post);
      }

      if (includeBoots && bootMat) {
        for (const bz of bootPositionsZ) {
          const bootGroup = new THREE.Group();
          bootGroup.position.set(0, 0, bz);

          // Dark skate sole plate
          const sole = new THREE.Mesh(
            new THREE.BoxGeometry(0.16, 0.045, 0.31),
            this.matBootSole
          );
          sole.position.set(0, 0.135, -0.02);
          bootGroup.add(sole);

          // Sculpted faceted boot body + toe box
          const bootMain = new THREE.Mesh(
            new THREE.CylinderGeometry(0.088, 0.1, 0.18, 8),
            bootMat
          );
          bootMain.position.set(0, 0.23, 0.02);
          bootGroup.add(bootMain);

          const toeBox = new THREE.Mesh(
            new THREE.DodecahedronGeometry(0.095, 0),
            bootMat
          );
          toeBox.scale.set(0.95, 0.68, 1.38);
          toeBox.position.set(0, 0.19, -0.09);
          bootGroup.add(toeBox);

          // Crisp horizontal lace bars across instep
          for (let l = 0; l < 3; l++) {
            const lace = new THREE.Mesh(
              new THREE.BoxGeometry(0.085, 0.015, 0.018),
              this.matBootLace
            );
            lace.position.set(0, 0.22 + l * 0.032, -0.062 - (2 - l) * 0.016);
            bootGroup.add(lace);
          }

          // Cozy folded ankle cuff
          const cuff = new THREE.Mesh(
            new THREE.TorusGeometry(0.086, 0.028, 6, 10),
            this.matBootCuff
          );
          cuff.rotation.x = Math.PI / 2;
          cuff.position.set(0, 0.32, 0.02);
          bootGroup.add(cuff);

          rig.add(bootGroup);
        }
      }

      this.modelHost.add(rig);
      return rig;
    };

    const leftRig = buildOneSide(-REGULAR_STANCE_HALF_WIDTH);
    const rightRig = buildOneSide(REGULAR_STANCE_HALF_WIDTH);
    this.leftFootRig = leftRig;
    this.rightFootRig = rightRig;
    return { leftRig, rightRig };
  }

  /**
   * Oversized glossy chibi eye with bright Pixar specular catchlight + lower sparkle.
   */
  private addChibiEye(
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    radius = 0.068
  ): void {
    const eyeGroup = new THREE.Group();
    eyeGroup.position.set(x, y, z);

    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 12, 10),
      this.matGlossyEye
    );
    ball.scale.set(0.95, 1.08, 0.62);
    eyeGroup.add(ball);

    const glintMain = new THREE.Mesh(
      new THREE.SphereGeometry(radius * 0.34, 8, 6),
      this.matEyeSparkle
    );
    glintMain.position.set(radius * 0.26, radius * 0.28, -radius * 0.56);
    eyeGroup.add(glintMain);

    const glintSub = new THREE.Mesh(
      new THREE.SphereGeometry(radius * 0.16, 6, 6),
      this.matEyeSparkle
    );
    glintSub.position.set(-radius * 0.24, -radius * 0.24, -radius * 0.55);
    eyeGroup.add(glintSub);

    parent.add(eyeGroup);
  }

  /**
   * Expressive stylized eyebrows (as seen on Polar Bear, Seal, Reindeer, Wolf portraits).
   */
  private addEyebrows(
    parent: THREE.Object3D,
    xOffset: number,
    y: number,
    z: number,
    colorHex = 0x2a3446,
    tilt = 0.22
  ): void {
    const browMat = this.createFacetedFurMat(colorHex, 0x94a3b8, 0.72);
    const browGeo = new THREE.CapsuleGeometry(0.018, 0.055, 4, 6);
    browGeo.rotateZ(Math.PI / 2);
    for (const side of [-1, 1]) {
      const brow = new THREE.Mesh(browGeo, browMat);
      brow.position.set(side * xOffset, y, z);
      brow.rotation.z = -side * tilt;
      parent.add(brow);
    }
  }

  /**
   * Soft rosy oval blush cheeks.
   */
  private addBlushCheeks(
    parent: THREE.Object3D,
    xOffset: number,
    y: number,
    z: number,
    radius = 0.062
  ): void {
    const cheekGeo = new THREE.IcosahedronGeometry(radius, 1);
    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(cheekGeo, this.matBlush);
      cheek.scale.set(1.28, 0.68, 0.36);
      cheek.position.set(side * xOffset, y, z);
      cheek.rotation.y = side * 0.22;
      parent.add(cheek);
    }
  }

  /**
   * Chunky double-wrapped ribbed knitted wool collar + sculpted back knot +
   * TWO continuous rippling dynamic cloth ribbon tails with dense knit yarn fringe tassels.
   */
  private addFlowingScarf(neckY: number, neckZ: number, radius = 0.31): void {
    // Double-stacked chunky knitted wool neck wraps (like the thick ribbed scarves in Stitch!)
    const collarLower = new THREE.Mesh(
      new THREE.TorusGeometry(radius + 0.018, 0.078, 9, 18),
      this.matScarf
    );
    collarLower.rotation.x = Math.PI / 2;
    collarLower.scale.set(1.03, 1.03, 1.05);
    collarLower.position.set(0, neckY - 0.03, neckZ);
    this.modelHost.add(collarLower);

    const collarUpper = new THREE.Mesh(
      new THREE.TorusGeometry(radius, 0.072, 9, 18),
      this.matScarf
    );
    collarUpper.rotation.x = Math.PI / 2;
    collarUpper.scale.set(1.0, 1.0, 1.08);
    collarUpper.position.set(0, neckY + 0.055, neckZ);
    this.modelHost.add(collarUpper);

    // Sculpted back knot sitting prominently at the back-right of the neck
    const knot = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.098, 0),
      this.matScarf
    );
    knot.scale.set(1.2, 0.9, 0.95);
    knot.position.set(0.06, neckY + 0.01, neckZ + radius + 0.04);
    this.modelHost.add(knot);

    // Primary longer flowing scarf tail + secondary shorter playful ribbon tail
    const tailSpecs = [
      {
        origin: new THREE.Vector3(0.05, neckY + 0.01, neckZ + radius + 0.05),
        length: 1.08,
        baseWidth: 0.18,
        tipWidth: 0.23,
        phaseOffset: 0.0,
        droopBias: -0.06,
        sideOffset: 0.06,
      },
      {
        origin: new THREE.Vector3(-0.05, neckY - 0.04, neckZ + radius + 0.03),
        length: 0.76,
        baseWidth: 0.145,
        tipWidth: 0.19,
        phaseOffset: 1.55,
        droopBias: -0.16,
        sideOffset: -0.08,
      },
    ];

    for (const spec of tailSpecs) {
      const vertCount = (SCARF_SEGMENTS + 1) * 2;
      const positions = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const indices: number[] = [];

      for (let i = 0; i <= SCARF_SEGMENTS; i++) {
        const v = i / SCARF_SEGMENTS;
        uvs[i * 4] = 0;
        uvs[i * 4 + 1] = v * 1.15;
        uvs[i * 4 + 2] = 1;
        uvs[i * 4 + 3] = v * 1.15;

        if (i < SCARF_SEGMENTS) {
          const a = i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          indices.push(a, c, b, b, c, d);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setIndex(indices);

      const ribbonMesh = new THREE.Mesh(geo, this.matScarf);
      ribbonMesh.frustumCulled = false;
      this.modelHost.add(ribbonMesh);

      // 5 dangling knit yarn fringe tassels attached to trailing edge
      const tasselGroup = new THREE.Group();
      const tasselGeo = new THREE.CylinderGeometry(0.012, 0.008, 0.12, 5);
      tasselGeo.rotateX(Math.PI / 2);
      tasselGeo.translate(0, 0, 0.06);
      const tasselCount = 5;
      for (let k = 0; k < tasselCount; k++) {
        const frac = k / (tasselCount - 1) - 0.5;
        const tassel = new THREE.Mesh(tasselGeo, this.matScarfFringe);
        tassel.position.set(frac * spec.tipWidth * 0.88, 0, 0);
        tasselGroup.add(tassel);
      }
      this.modelHost.add(tasselGroup);

      const rig: ScarfRibbonRig = {
        geo,
        positions,
        origin: spec.origin,
        length: spec.length,
        baseWidth: spec.baseWidth,
        tipWidth: spec.tipWidth,
        phaseOffset: spec.phaseOffset,
        droopBias: spec.droopBias,
        sideOffset: spec.sideOffset,
        tasselGroup,
      };
      this.scarfRibbons.push(rig);
      this.updateScarfRibbon(rig, 0, 12, 0, 0);
    }
  }

  private updateScarfRibbon(
    rig: ScarfRibbonRig,
    t: number,
    speed: number,
    lateralVel: number,
    leanRad: number
  ): void {
    const speedFactor = THREE.MathUtils.clamp(speed / 30, 0.25, 1.45);
    const waveFreq = 6.4 + speedFactor * 6.0;
    const stretch = 0.88 + speedFactor * 0.25;
    const effectiveLen = rig.length * stretch;

    let lastCx = rig.origin.x;
    let lastCy = rig.origin.y;
    let lastCz = rig.origin.z;
    let prevCx = lastCx;
    let prevCy = lastCy;
    let prevCz = lastCz;

    for (let i = 0; i <= SCARF_SEGMENTS; i++) {
      const f = i / SCARF_SEGMENTS;
      const env = f * f * 0.65 + f * 0.35;

      const swayX =
        Math.sin(t * waveFreq - f * 5.4 + rig.phaseOffset) *
          (0.1 + 0.055 * speedFactor) *
          env +
        rig.sideOffset * f -
        lateralVel * 0.016 * f * f -
        leanRad * 0.18 * f;

      const flutterY =
        Math.cos(t * waveFreq * 0.78 - f * 4.2 + rig.phaseOffset) *
          0.052 *
          env +
        rig.droopBias * Math.pow(f, 1.15) * (1.25 - speedFactor * 0.38);

      const cx = rig.origin.x + swayX;
      const cy = rig.origin.y + flutterY;
      const cz = rig.origin.z + f * effectiveLen;

      const roll =
        Math.sin(t * waveFreq * 0.85 - f * 4.8 + rig.phaseOffset) * 0.44 * f -
        leanRad * 0.35 * f;
      const halfW = THREE.MathUtils.lerp(rig.baseWidth, rig.tipWidth, f) * 0.5;
      const dx = Math.cos(roll) * halfW;
      const dy = Math.sin(roll) * halfW;

      const idxL = i * 6;
      const idxR = idxL + 3;
      rig.positions[idxL] = cx - dx;
      rig.positions[idxL + 1] = cy - dy;
      rig.positions[idxL + 2] = cz;

      rig.positions[idxR] = cx + dx;
      rig.positions[idxR + 1] = cy + dy;
      rig.positions[idxR + 2] = cz;

      if (i === SCARF_SEGMENTS - 1) {
        prevCx = cx;
        prevCy = cy;
        prevCz = cz;
      } else if (i === SCARF_SEGMENTS) {
        lastCx = cx;
        lastCy = cy;
        lastCz = cz;
      }
    }

    rig.geo.attributes.position.needsUpdate = true;
    rig.geo.computeVertexNormals();

    rig.tasselGroup.position.set(lastCx, lastCy, lastCz);
    const tx = lastCx - prevCx;
    const ty = lastCy - prevCy;
    const tz = Math.max(0.001, lastCz - prevCz);
    rig.tasselGroup.rotation.set(
      -Math.atan2(ty, tz) * 0.75,
      Math.atan2(tx, tz) * 0.85,
      Math.sin(t * waveFreq - 5.4 + rig.phaseOffset) * 0.38
    );
  }

  /**
   * 1. FACETED PENGUIN (Stitch Match):
   * Sculpted 10-sided pear body in deep midnight-slate with snow-white belly,
   * signature golden-ochre side-cheek & under-flipper highlights, sharp orange
   * triangular beak, webbed orange feet on curved steel blades, glacier-blue knit scarf.
   */
  private buildPenguin(): void {
    const navyMat = this.createFacetedFurMat(0x1b273b, 0x6ba3d6, 0.52);
    const whiteMat = this.createFacetedFurMat(0xf4f8fd, 0xdbeafe, 0.66);
    const goldAccentMat = this.createFacetedFurMat(0xdcb03a, 0xfde68a, 0.6);
    const beakMat = new THREE.MeshPhysicalMaterial({
      color: 0xf48c25,
      roughness: 0.32,
      clearcoat: 0.35,
      flatShading: true,
    });

    const { leftRig, rightRig } = this.addCurvedSkates(0.66, false);

    // Sculpted faceted webbed orange penguin feet on the curved blades
    const footGeo = new THREE.ConeGeometry(0.115, 0.26, 5);
    footGeo.rotateX(-Math.PI / 2);
    footGeo.scale(1.15, 0.44, 1.0);
    for (const rig of [leftRig, rightRig]) {
      const foot = new THREE.Mesh(footGeo, beakMat);
      foot.position.set(0, 0.145, -0.05);
      rig.add(foot);
    }

    // Crisp faceted pear-shaped body (10 radial segments -> Stitch low-poly geometry!)
    const bodyProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.28, 0.05),
      new THREE.Vector2(0.43, 0.22),
      new THREE.Vector2(0.45, 0.42),
      new THREE.Vector2(0.39, 0.64),
      new THREE.Vector2(0.31, 0.79),
      new THREE.Vector2(0.17, 0.89),
      new THREE.Vector2(0.0, 0.91),
    ];
    const body = new THREE.Mesh(new THREE.LatheGeometry(bodyProfile, 10), navyMat);
    body.position.set(0, 0.15, 0);
    body.scale.set(1.02, 1.0, 0.96);
    this.modelHost.add(body);

    // Crisp faceted white oval belly
    const belly = new THREE.Mesh(new THREE.IcosahedronGeometry(0.36, 1), whiteMat);
    belly.scale.set(0.92, 1.08, 0.65);
    belly.position.set(0, 0.57, -0.21);
    this.modelHost.add(belly);

    // Sculpted faceted round head
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.22, -0.02);

    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.4, 1), navyMat);
    head.scale.set(1.06, 0.95, 1.0);
    headGroup.add(head);

    // Heart-shaped white facial mask + golden-ochre Emperor side ear patches (Stitch penguin!)
    for (const side of [-1, 1]) {
      const facePatch = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.22, 1),
        whiteMat
      );
      facePatch.scale.set(0.86, 1.02, 0.56);
      facePatch.position.set(side * 0.12, -0.03, -0.25);
      headGroup.add(facePatch);

      const goldCheek = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.125, 0),
        goldAccentMat
      );
      goldCheek.scale.set(0.65, 1.15, 0.8);
      goldCheek.position.set(side * 0.27, -0.05, -0.17);
      headGroup.add(goldCheek);
    }
    const chinPatch = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.21, 1),
      whiteMat
    );
    chinPatch.scale.set(1.05, 0.74, 0.58);
    chinPatch.position.set(0, -0.14, -0.26);
    headGroup.add(chinPatch);

    // Sparkling chibi eyes + sculpted triangular orange beak
    this.addChibiEye(headGroup, -0.15, 0.03, -0.35, 0.068);
    this.addChibiEye(headGroup, 0.15, 0.03, -0.35, 0.068);

    const beakUpper = new THREE.Mesh(new THREE.ConeGeometry(0.088, 0.19, 4), beakMat);
    beakUpper.rotation.x = -Math.PI / 2;
    beakUpper.rotation.z = Math.PI / 4;
    beakUpper.scale.set(1.18, 0.72, 1.0);
    beakUpper.position.set(0, -0.025, -0.44);
    headGroup.add(beakUpper);

    const beakLower = new THREE.Mesh(new THREE.ConeGeometry(0.062, 0.13, 4), beakMat);
    beakLower.rotation.x = -Math.PI / 2;
    beakLower.rotation.z = Math.PI / 4;
    beakLower.scale.set(1.05, 0.58, 1.0);
    beakLower.position.set(0, -0.075, -0.41);
    headGroup.add(beakLower);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Faceted blade-shaped flippers with golden under-trim (visible on carves!)
    const buildFlipper = (side: -1 | 1): THREE.Group => {
      const wing = new THREE.Group();
      wing.position.set(side * 0.4, 0.84, 0.01);
      wing.rotation.z = side * 0.58;

      const outer = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), navyMat);
      outer.scale.set(0.32, 1.45, 0.64);
      outer.position.set(0, -0.18, 0);
      wing.add(outer);

      const innerTrim = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.16, 0),
        goldAccentMat
      );
      innerTrim.scale.set(0.24, 1.2, 0.48);
      innerTrim.position.set(-side * 0.03, -0.2, -0.03);
      wing.add(innerTrim);

      return wing;
    };

    const leftWing = buildFlipper(-1);
    const rightWing = buildFlipper(1);
    this.leftWingPivot = leftWing;
    this.rightWingPivot = rightWing;
    this.modelHost.add(leftWing, rightWing);

    // Crisp stubby faceted penguin tail
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.32, 0.39);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.115, 0.24, 5), navyMat);
    tail.rotation.x = 1.22;
    tail.position.set(0, 0, 0.08);
    tailPivot.add(tail);
    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(0.94, -0.01, 0.33);
  }

  /**
   * 2. FACETED POLAR BEAR (Stitch Match — Polar Bear Portrait + Aurora Sprint):
   * Sturdy faceted snow-white bear with cool glacier shadow tones, crimson laced skate boots,
   * crimson flowing scarf, dark paw pads on paws, expressive dark eyebrows, pom-pom tail!
   */
  private buildPolarBear(): void {
    const furMat = this.createFacetedFurMat(0xeef6ff, 0xbae0ff, 0.68);
    const iceShadeMat = this.createFacetedFurMat(0xd6e8f8, 0xa8d4fc, 0.72);
    const padMat = this.createFacetedFurMat(0x1f2b3d, 0x64748b, 0.6);

    // Signature crimson laced skate boots (matching Aurora Sprint!)
    const { leftRig, rightRig } = this.addCurvedSkates(0.76, true, 0xa61d34);

    // Muscular faceted polar bear legs
    const legGeo = new THREE.CylinderGeometry(0.125, 0.11, 0.26, 7);
    for (const rig of [leftRig, rightRig]) {
      const leg = new THREE.Mesh(legGeo, furMat);
      leg.position.set(0, 0.4, 0.01);
      rig.add(leg);
    }

    // Broad sculpted faceted bear torso (10-sided LatheGeometry -> crisp facets!)
    const torsoProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.35, 0.06),
      new THREE.Vector2(0.5, 0.26),
      new THREE.Vector2(0.52, 0.48),
      new THREE.Vector2(0.46, 0.7),
      new THREE.Vector2(0.34, 0.85),
      new THREE.Vector2(0.0, 0.91),
    ];
    const torso = new THREE.Mesh(new THREE.LatheGeometry(torsoProfile, 10), furMat);
    torso.position.set(0, 0.35, 0);
    torso.scale.set(1.06, 1.0, 0.96);
    this.modelHost.add(torso);

    const tummy = new THREE.Mesh(new THREE.IcosahedronGeometry(0.35, 1), iceShadeMat);
    tummy.scale.set(0.96, 0.96, 0.56);
    tummy.position.set(0, 0.72, -0.34);
    this.modelHost.add(tummy);

    // Oversized faceted polar bear head
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.44, -0.04);

    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.43, 1), furMat);
    head.scale.set(1.12, 0.95, 1.02);
    headGroup.add(head);

    // Rounded faceted bear ears with frosted inner cups
    for (const side of [-1, 1]) {
      const earOuter = new THREE.Mesh(new THREE.DodecahedronGeometry(0.145, 0), furMat);
      earOuter.scale.set(1.0, 0.96, 0.65);
      earOuter.position.set(side * 0.34, 0.31, -0.01);
      headGroup.add(earOuter);

      const earInner = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.088, 0),
        iceShadeMat
      );
      earInner.scale.set(1.0, 0.92, 0.42);
      earInner.position.set(side * 0.34, 0.3, -0.08);
      headGroup.add(earInner);
    }

    // Faceted blocky snout + glossy dark nose
    const snout = new THREE.Mesh(new THREE.DodecahedronGeometry(0.185, 0), iceShadeMat);
    snout.scale.set(1.2, 0.82, 1.08);
    snout.position.set(0, -0.08, -0.39);
    headGroup.add(snout);

    const nose = new THREE.Mesh(new THREE.DodecahedronGeometry(0.072, 0), this.matGlossyEye);
    nose.scale.set(1.26, 0.82, 0.85);
    nose.position.set(0, -0.015, -0.54);
    headGroup.add(nose);

    // Glossy eyes + expressive eyebrows
    this.addChibiEye(headGroup, -0.18, 0.07, -0.38, 0.065);
    this.addChibiEye(headGroup, 0.18, 0.07, -0.38, 0.065);
    this.addEyebrows(headGroup, 0.18, 0.18, -0.39, 0x3b4d66, 0.18);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Sturdy faceted polar bear arms with cute dark paw pads visible from chase cam!
    const buildBearArm = (side: -1 | 1): THREE.Group => {
      const arm = new THREE.Group();
      arm.position.set(side * 0.48, 1.02, -0.02);
      arm.rotation.set(-0.18, 0, side * 0.48);

      const upper = new THREE.Mesh(
        new THREE.CylinderGeometry(0.115, 0.105, 0.34, 7),
        furMat
      );
      upper.position.set(0, -0.16, 0);
      arm.add(upper);

      const paw = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), furMat);
      paw.position.set(0, -0.35, -0.02);
      arm.add(paw);

      // Cute dark paw pad + 3 tiny toe beans (directly inspired by Aurora Sprint!)
      const mainPad = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.02, 6), padMat);
      mainPad.rotation.x = Math.PI / 2;
      mainPad.position.set(0, -0.36, 0.095);
      arm.add(mainPad);
      for (const tx of [-0.042, 0, 0.042]) {
        const toe = new THREE.Mesh(new THREE.SphereGeometry(0.018, 6, 5), padMat);
        toe.position.set(tx, -0.3, 0.098);
        arm.add(toe);
      }

      return arm;
    };

    const leftArm = buildBearArm(-1);
    const rightArm = buildBearArm(1);
    this.leftWingPivot = leftArm;
    this.rightWingPivot = rightArm;
    this.modelHost.add(leftArm, rightArm);

    // Faceted pom-pom bear tail
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.58, 0.49);
    const tail = new THREE.Mesh(new THREE.DodecahedronGeometry(0.145, 0), furMat);
    tailPivot.add(tail);
    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(1.12, -0.03, 0.37);
  }

  /**
   * 3. FACETED HARP SEAL (Stitch Match):
   * Plump snow-white faceted baby seal pup with dark charcoal laced skate boots,
   * deep pine-teal chunky knit scarf, giant glossy puppy eyes, expressive brows,
   * `:3` whisker-dotted cheeks & crisp whiskers!
   */
  private buildSeal(): void {
    const furMat = this.createFacetedFurMat(0xf4f9ff, 0xd8eeff, 0.64);
    const bellyMat = this.createFacetedFurMat(0xffffff, 0xe8f5ff, 0.68);
    const backShadeMat = this.createFacetedFurMat(0xcfdff0, 0xa8d0f2, 0.62);
    const whiskerMat = new THREE.MeshBasicMaterial({ color: 0x334155 });

    // Charcoal laced skate boots matching Stitch Seal portrait!
    this.addCurvedSkates(0.9, true, 0x2a3545);

    // Smoothly faceted plump teardrop baby-seal body
    const sealProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.24, 0.08),
      new THREE.Vector2(0.43, 0.3),
      new THREE.Vector2(0.48, 0.58),
      new THREE.Vector2(0.43, 0.88),
      new THREE.Vector2(0.32, 1.18),
      new THREE.Vector2(0.18, 1.4),
      new THREE.Vector2(0.0, 1.5),
    ];
    const bodyGeo = new THREE.LatheGeometry(sealProfile, 10);
    bodyGeo.rotateX(Math.PI / 2);
    bodyGeo.translate(0, 0, -0.68);
    const body = new THREE.Mesh(bodyGeo, furMat);
    body.scale.set(1.04, 0.85, 1.0);
    body.position.set(0, 0.54, 0);
    this.modelHost.add(body);

    const saddle = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.36, 1),
      backShadeMat
    );
    saddle.scale.set(0.96, 0.42, 1.32);
    saddle.position.set(0, 0.72, 0.08);
    this.modelHost.add(saddle);

    // Oversized adorable faceted seal head
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.96, -0.54);

    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.41, 1), furMat);
    head.scale.set(1.08, 0.95, 0.98);
    headGroup.add(head);

    // Twin `:3` whisker puffs + fine whisker filaments
    for (const side of [-1, 1]) {
      const puff = new THREE.Mesh(new THREE.DodecahedronGeometry(0.125, 0), bellyMat);
      puff.scale.set(1.12, 0.86, 0.88);
      puff.position.set(side * 0.11, -0.1, -0.34);
      headGroup.add(puff);

      for (const wy of [-0.08, -0.12]) {
        const whisker = new THREE.Mesh(
          new THREE.CylinderGeometry(0.005, 0.004, 0.18, 4),
          whiskerMat
        );
        whisker.rotation.z = Math.PI / 2 + side * (wy === -0.08 ? 0.12 : -0.12);
        whisker.position.set(side * 0.24, wy, -0.35);
        headGroup.add(whisker);
      }
    }

    const nose = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.064, 0),
      this.matGlossyEye
    );
    nose.scale.set(1.24, 0.82, 0.85);
    nose.position.set(0, -0.04, -0.42);
    headGroup.add(nose);

    this.addChibiEye(headGroup, -0.17, 0.06, -0.34, 0.078);
    this.addChibiEye(headGroup, 0.17, 0.06, -0.34, 0.078);
    this.addEyebrows(headGroup, 0.16, 0.19, -0.33, 0x64748b, 0.16);
    this.addBlushCheeks(headGroup, 0.28, -0.06, -0.29, 0.064);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Sculpted faceted side paddle flippers
    const flipGeo = new THREE.OctahedronGeometry(0.22, 0);
    flipGeo.scale(1.45, 0.34, 0.72);

    const leftFlip = new THREE.Group();
    leftFlip.position.set(-0.42, 0.48, -0.18);
    leftFlip.rotation.set(0, 0.28, -0.18);
    leftFlip.add(new THREE.Mesh(flipGeo, furMat));

    const rightFlip = new THREE.Group();
    rightFlip.position.set(0.42, 0.48, -0.18);
    rightFlip.rotation.set(0, -0.28, 0.18);
    rightFlip.add(new THREE.Mesh(flipGeo, furMat));

    this.leftWingPivot = leftFlip;
    this.rightWingPivot = rightFlip;
    this.modelHost.add(leftFlip, rightFlip);

    // Twin faceted tail flippers fluttering behind
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.46, 0.74);
    const finGeo = new THREE.OctahedronGeometry(0.2, 0);
    finGeo.scale(0.68, 0.3, 1.45);
    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(finGeo, backShadeMat);
      fin.position.set(side * 0.14, 0.02, 0.18);
      fin.rotation.y = side * -0.34;
      fin.rotation.x = 0.14;
      tailPivot.add(fin);
    }
    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(0.76, -0.34, 0.35);
  }

  /**
   * 4. FACETED REINDEER (Stitch Match):
   * Warm faceted chestnut coat with cream chest & muzzle, midnight-navy laced skate boots,
   * cranberry-red knit scarf, crisp angular ivory antlers, expressive brows & rosy cheeks!
   */
  private buildReindeer(): void {
    const coatMat = this.createFacetedFurMat(0x8c5a37, 0xd8a880, 0.72);
    const creamMat = this.createFacetedFurMat(0xf4e6d4, 0xfff5e8, 0.76);
    const antlerMat = this.createFacetedFurMat(0xe8dcc8, 0xf8f3eb, 0.56);
    const noseMat = new THREE.MeshPhysicalMaterial({
      color: 0xd92b4b,
      emissive: 0x99122e,
      emissiveIntensity: 0.55,
      roughness: 0.2,
      clearcoat: 0.85,
      flatShading: true,
    });

    // Navy laced skate boots matching Stitch Reindeer portrait!
    const { leftRig, rightRig } = this.addCurvedSkates(0.98, true, 0x2c4770, [
      -0.24,
      0.24,
    ]);

    const legGeo = new THREE.CylinderGeometry(0.072, 0.064, 0.28, 7);
    for (const rig of [leftRig, rightRig]) {
      for (const z of [-0.24, 0.24]) {
        const leg = new THREE.Mesh(legGeo, coatMat);
        leg.position.set(0, 0.44, z);
        rig.add(leg);
      }
    }

    // Faceted reindeer torso + fluffy cream chest
    const bodyGeo = new THREE.CylinderGeometry(0.28, 0.31, 0.58, 9);
    bodyGeo.rotateX(Math.PI / 2);
    const body = new THREE.Mesh(bodyGeo, coatMat);
    body.scale.set(1.04, 0.94, 1.0);
    body.position.set(0, 0.76, 0.02);
    this.modelHost.add(body);

    const chestFluff = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.27, 1),
      creamMat
    );
    chestFluff.scale.set(1.04, 1.06, 0.86);
    chestFluff.position.set(0, 0.78, -0.32);
    this.modelHost.add(chestFluff);

    const neck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.18, 0.32, 8),
      coatMat
    );
    neck.rotation.x = 0.24;
    neck.position.set(0, 1.04, -0.3);
    this.modelHost.add(neck);

    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.38, -0.42);

    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.37, 1), coatMat);
    head.scale.set(1.06, 0.94, 1.04);
    headGroup.add(head);

    const muzzle = new THREE.Mesh(new THREE.DodecahedronGeometry(0.2, 0), creamMat);
    muzzle.scale.set(1.1, 0.82, 1.2);
    muzzle.position.set(0, -0.08, -0.34);
    headGroup.add(muzzle);

    const nose = new THREE.Mesh(new THREE.DodecahedronGeometry(0.08, 0), noseMat);
    nose.position.set(0, -0.015, -0.53);
    headGroup.add(nose);

    this.addChibiEye(headGroup, -0.17, 0.06, -0.33, 0.066);
    this.addChibiEye(headGroup, 0.17, 0.06, -0.33, 0.066);
    this.addEyebrows(headGroup, 0.16, 0.18, -0.32, 0x4a2c1a, 0.16);
    this.addBlushCheeks(headGroup, 0.26, -0.05, -0.29, 0.065);

    // Faceted perky ears
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.OctahedronGeometry(0.15, 0), coatMat);
      ear.scale.set(0.75, 1.25, 0.42);
      ear.position.set(side * 0.35, 0.16, -0.02);
      ear.rotation.z = -side * 1.05;
      headGroup.add(ear);

      const earIn = new THREE.Mesh(new THREE.OctahedronGeometry(0.095, 0), creamMat);
      earIn.scale.set(0.7, 1.1, 0.3);
      earIn.position.set(side * 0.35, 0.15, -0.055);
      earIn.rotation.z = -side * 1.05;
      headGroup.add(earIn);
    }

    // Crisp angular branching low-poly antlers (hexagonal tubes for sculpted Stitch facets!)
    for (const side of [-1, 1]) {
      const mainCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.13, 0.29, -0.02),
        new THREE.Vector3(side * 0.26, 0.54, -0.01),
        new THREE.Vector3(side * 0.4, 0.74, -0.05),
        new THREE.Vector3(side * 0.44, 0.92, -0.1),
      ]);
      headGroup.add(
        new THREE.Mesh(
          new THREE.TubeGeometry(mainCurve, 7, 0.04, 5, false),
          antlerMat
        )
      );

      const tineA = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.26, 0.54, -0.01),
        new THREE.Vector3(side * 0.29, 0.66, -0.18),
        new THREE.Vector3(side * 0.27, 0.79, -0.26),
      ]);
      headGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(tineA, 5, 0.03, 5, false), antlerMat)
      );

      const tineB = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.36, 0.68, -0.04),
        new THREE.Vector3(side * 0.5, 0.76, 0.02),
        new THREE.Vector3(side * 0.56, 0.87, 0.03),
      ]);
      headGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(tineB, 5, 0.028, 5, false), antlerMat)
      );
    }

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Cute faceted cream tail
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.84, 0.44);
    const tail = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), creamMat);
    tail.scale.set(0.85, 1.15, 1.15);
    tailPivot.add(tail);
    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(1.04, -0.3, 0.27);
  }

  /**
   * 5. FACETED ARCTIC FOX (Stitch Match):
   * Sleek crystal-white faceted fox with dramatic angular cheek ruffs, tall crisp ears,
   * white laced skate boots, sky-blue striped scarf, and an oversized sweeping faceted brush tail!
   */
  private buildArcticFox(): void {
    const snowFur = this.createFacetedFurMat(0xf5faff, 0xd8eeff, 0.66);
    const frostTip = this.createFacetedFurMat(0xc5def4, 0xa8d4fa, 0.68);

    // White laced skate boots matching Stitch Arctic Fox portrait!
    const { leftRig, rightRig } = this.addCurvedSkates(0.92, true, 0xe8f2fc, [
      -0.23,
      0.23,
    ]);

    const legGeo = new THREE.CylinderGeometry(0.068, 0.06, 0.24, 6);
    for (const rig of [leftRig, rightRig]) {
      for (const z of [-0.23, 0.23]) {
        const leg = new THREE.Mesh(legGeo, snowFur);
        leg.position.set(0, 0.41, z);
        rig.add(leg);
      }
    }

    // Sleek faceted fox torso + sculpted chest ruff
    const bodyGeo = new THREE.CylinderGeometry(0.25, 0.28, 0.54, 8);
    bodyGeo.rotateX(Math.PI / 2);
    const body = new THREE.Mesh(bodyGeo, snowFur);
    body.scale.set(1.04, 0.92, 1.0);
    body.position.set(0, 0.68, 0.02);
    this.modelHost.add(body);

    const ruff = new THREE.Mesh(new THREE.DodecahedronGeometry(0.25, 0), snowFur);
    ruff.scale.set(1.12, 1.0, 0.85);
    ruff.position.set(0, 0.72, -0.28);
    this.modelHost.add(ruff);

    // Oversized faceted geometric fox head
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.1, -0.38);

    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.38, 1), snowFur);
    head.scale.set(1.14, 0.92, 0.96);
    headGroup.add(head);

    // Angular sculpted cheek ruffs
    for (const side of [-1, 1]) {
      const cheekTuft = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.28, 5), snowFur);
      cheekTuft.rotation.z = side * 1.28;
      cheekTuft.position.set(side * 0.37, -0.07, -0.02);
      headGroup.add(cheekTuft);
    }

    // Sharp pointed faceted fox snout + dark glossy nose
    const muzzle = new THREE.Mesh(new THREE.ConeGeometry(0.145, 0.28, 5), snowFur);
    muzzle.rotation.x = -Math.PI / 2;
    muzzle.scale.set(1.1, 1.0, 0.84);
    muzzle.position.set(0, -0.07, -0.41);
    headGroup.add(muzzle);

    const nose = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.055, 0),
      this.matGlossyEye
    );
    nose.position.set(0, -0.06, -0.55);
    headGroup.add(nose);

    // Large pointed low-poly fox ears with glacier-frost inner recesses
    for (const side of [-1, 1]) {
      const earOuter = new THREE.Mesh(new THREE.ConeGeometry(0.155, 0.4, 4), snowFur);
      earOuter.scale.set(1.0, 1.0, 0.65);
      earOuter.position.set(side * 0.22, 0.39, -0.02);
      earOuter.rotation.z = -side * 0.24;
      headGroup.add(earOuter);

      const earInner = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.26, 4), frostTip);
      earInner.scale.set(1.0, 1.0, 0.42);
      earInner.position.set(side * 0.21, 0.36, -0.07);
      earInner.rotation.z = -side * 0.24;
      headGroup.add(earInner);
    }

    this.addChibiEye(headGroup, -0.17, 0.04, -0.34, 0.068);
    this.addChibiEye(headGroup, 0.17, 0.04, -0.34, 0.068);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Iconic oversized faceted snow-plume Arctic fox brush tail!
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.72, 0.4);
    const tailProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.13, 0.1),
      new THREE.Vector2(0.28, 0.32),
      new THREE.Vector2(0.34, 0.58),
      new THREE.Vector2(0.28, 0.84),
      new THREE.Vector2(0.16, 1.06),
      new THREE.Vector2(0.0, 1.24),
    ];
    const tailGeo = new THREE.LatheGeometry(tailProfile, 7);
    tailGeo.rotateX(Math.PI / 2 - 0.24);
    const tailMain = new THREE.Mesh(tailGeo, snowFur);
    tailPivot.add(tailMain);

    const tailFrostTip = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.38, 6), frostTip);
    tailFrostTip.rotation.x = Math.PI / 2 - 0.24;
    tailFrostTip.position.set(0, 0.24, 1.08);
    tailPivot.add(tailFrostTip);

    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(0.86, -0.28, 0.28);
  }

  /**
   * 6. FACETED ARCTIC WOLF (Stitch Match):
   * Sculpted silver-slate wolf with sharp snowy cheek & chest ruff, dark-tipped upright ears,
   * crimson chunky scarf, silver-white laced skate boots, and a sweeping faceted wolf tail!
   */
  private buildArcticWolf(): void {
    const slateCoat = this.createFacetedFurMat(0x7c90a8, 0xc8ddf2, 0.68);
    const darkTip = this.createFacetedFurMat(0x3a4d66, 0x7c98b8, 0.68);
    const snowMask = this.createFacetedFurMat(0xf0f6fc, 0xe0f2fe, 0.72);

    // Silver-white laced skate boots matching Stitch Arctic Wolf portrait!
    const { leftRig, rightRig } = this.addCurvedSkates(0.96, true, 0xd4e2f0, [
      -0.25,
      0.25,
    ]);

    const legGeo = new THREE.CylinderGeometry(0.075, 0.065, 0.26, 6);
    for (const rig of [leftRig, rightRig]) {
      for (const z of [-0.25, 0.25]) {
        const leg = new THREE.Mesh(legGeo, slateCoat);
        leg.position.set(0, 0.42, z);
        rig.add(leg);
      }
    }

    // Athletic faceted wolf torso + dramatic snowy chest ruff
    const bodyGeo = new THREE.CylinderGeometry(0.28, 0.31, 0.58, 8);
    bodyGeo.rotateX(Math.PI / 2);
    const body = new THREE.Mesh(bodyGeo, slateCoat);
    body.scale.set(1.04, 0.94, 1.0);
    body.position.set(0, 0.74, 0.02);
    this.modelHost.add(body);

    const shoulderRuff = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.32, 0),
      snowMask
    );
    shoulderRuff.scale.set(1.16, 1.02, 0.9);
    shoulderRuff.position.set(0, 0.8, -0.3);
    this.modelHost.add(shoulderRuff);

    // Bold faceted wolf head
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.2, -0.4);

    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.39, 1), slateCoat);
    head.scale.set(1.1, 0.94, 1.0);
    headGroup.add(head);

    const faceMask = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.33, 1),
      snowMask
    );
    faceMask.scale.set(1.12, 0.74, 0.86);
    faceMask.position.set(0, -0.1, -0.14);
    headGroup.add(faceMask);

    for (const side of [-1, 1]) {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.28, 5), snowMask);
      tuft.rotation.z = side * 1.22;
      tuft.position.set(side * 0.38, -0.06, -0.02);
      headGroup.add(tuft);
    }

    const muzzle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.14, 0.26, 6),
      snowMask
    );
    muzzle.rotation.x = Math.PI / 2;
    muzzle.scale.set(1.06, 0.86, 1.0);
    muzzle.position.set(0, -0.08, -0.4);
    headGroup.add(muzzle);

    const nose = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.065, 0),
      this.matGlossyEye
    );
    nose.scale.set(1.24, 0.85, 0.9);
    nose.position.set(0, -0.045, -0.54);
    headGroup.add(nose);

    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.38, 4), slateCoat);
      ear.scale.set(1.0, 1.0, 0.65);
      ear.position.set(side * 0.23, 0.4, -0.01);
      ear.rotation.z = -side * 0.2;
      headGroup.add(ear);

      const earTip = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.16, 4), darkTip);
      earTip.scale.set(1.0, 1.0, 0.65);
      earTip.position.set(side * 0.25, 0.51, -0.01);
      earTip.rotation.z = -side * 0.2;
      headGroup.add(earTip);

      const earInner = new THREE.Mesh(
        new THREE.ConeGeometry(0.085, 0.23, 4),
        snowMask
      );
      earInner.scale.set(1.0, 1.0, 0.42);
      earInner.position.set(side * 0.22, 0.37, -0.06);
      earInner.rotation.z = -side * 0.2;
      headGroup.add(earInner);
    }

    this.addChibiEye(headGroup, -0.17, 0.05, -0.34, 0.068);
    this.addChibiEye(headGroup, 0.17, 0.05, -0.34, 0.068);
    this.addEyebrows(headGroup, 0.17, 0.16, -0.35, 0x334155, 0.22);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Sweeping two-tone faceted wolf tail
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.76, 0.44);
    const tailProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.12, 0.08),
      new THREE.Vector2(0.22, 0.32),
      new THREE.Vector2(0.25, 0.56),
      new THREE.Vector2(0.21, 0.8),
      new THREE.Vector2(0.12, 0.98),
      new THREE.Vector2(0.0, 1.1),
    ];
    const tailGeo = new THREE.LatheGeometry(tailProfile, 7);
    tailGeo.rotateX(Math.PI / 2 - 0.16);
    tailPivot.add(new THREE.Mesh(tailGeo, slateCoat));

    const tailTip = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.34, 6), snowMask);
    tailTip.rotation.x = Math.PI / 2 - 0.16;
    tailTip.position.set(0, 0.15, 0.98);
    tailPivot.add(tailTip);

    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(0.92, -0.3, 0.3);
  }

  /**
   * 7. FACETED ARCTIC BUNNY (Stitch Match):
   * Plump faceted snow-white arctic hare with tall upright icy-blue-lined ears,
   * delicate whiskers, pink button nose, frost-blue scarf, white figure-skate boots,
   * and a big faceted snow-puff tail!
   */
  private buildArcticBunny(): void {
    const bunnyWhite = this.createFacetedFurMat(0xf8fbff, 0xe0f2fe, 0.7);
    const softCream = this.createFacetedFurMat(0xeaf3fc, 0xcbe6fc, 0.74);
    const innerEarFrost = this.createFacetedFurMat(0x9fd0ef, 0xd8f0ff, 0.72);
    const pinkNoseMat = new THREE.MeshPhysicalMaterial({
      color: 0xff85a6,
      roughness: 0.28,
      clearcoat: 0.45,
      flatShading: true,
    });
    const whiskerMat = new THREE.MeshBasicMaterial({ color: 0x64748b });

    // Snow-white laced figure-skate boots matching Stitch Arctic Bunny portrait!
    const { leftRig, rightRig } = this.addCurvedSkates(0.72, true, 0xf2f7fd);

    const legGeo = new THREE.CylinderGeometry(0.09, 0.08, 0.16, 7);
    for (const rig of [leftRig, rightRig]) {
      const leg = new THREE.Mesh(legGeo, bunnyWhite);
      leg.position.set(0, 0.36, 0.01);
      rig.add(leg);
    }

    // Plump faceted pear-shaped hare body
    const bodyProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.28, 0.05),
      new THREE.Vector2(0.45, 0.22),
      new THREE.Vector2(0.47, 0.42),
      new THREE.Vector2(0.42, 0.62),
      new THREE.Vector2(0.32, 0.78),
      new THREE.Vector2(0.16, 0.88),
      new THREE.Vector2(0.0, 0.9),
    ];
    const body = new THREE.Mesh(
      new THREE.LatheGeometry(bodyProfile, 10),
      bunnyWhite
    );
    body.position.set(0, 0.3, 0.02);
    this.modelHost.add(body);

    const tummy = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.33, 1),
      softCream
    );
    tummy.scale.set(0.95, 1.02, 0.65);
    tummy.position.set(0, 0.7, -0.21);
    this.modelHost.add(tummy);

    // Chubby front paws held out for balance
    const armGeo = new THREE.OctahedronGeometry(0.14, 0);
    armGeo.scale(0.65, 1.25, 0.7);
    armGeo.translate(0, -0.1, 0);

    const leftPaw = new THREE.Group();
    leftPaw.position.set(-0.37, 0.94, -0.08);
    leftPaw.rotation.set(-0.35, 0, -0.45);
    leftPaw.add(new THREE.Mesh(armGeo, bunnyWhite));

    const rightPaw = new THREE.Group();
    rightPaw.position.set(0.37, 0.94, -0.08);
    rightPaw.rotation.set(-0.35, 0, 0.45);
    rightPaw.add(new THREE.Mesh(armGeo, bunnyWhite));
    this.leftWingPivot = leftPaw;
    this.rightWingPivot = rightPaw;
    this.modelHost.add(leftPaw, rightPaw);

    // Oversized faceted round bunny head with iconic tall upright glacier-lined ears
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.34, -0.04);

    const head = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.39, 1),
      bunnyWhite
    );
    head.scale.set(1.12, 0.94, 1.0);
    headGroup.add(head);

    for (const side of [-1, 1]) {
      const puff = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.115, 0),
        softCream
      );
      puff.scale.set(1.15, 0.85, 0.8);
      puff.position.set(side * 0.1, -0.1, -0.33);
      headGroup.add(puff);

      for (const wy of [-0.08, -0.12]) {
        const w = new THREE.Mesh(
          new THREE.CylinderGeometry(0.004, 0.003, 0.17, 4),
          whiskerMat
        );
        w.rotation.z = Math.PI / 2 + side * (wy === -0.08 ? 0.1 : -0.1);
        w.position.set(side * 0.24, wy, -0.34);
        headGroup.add(w);
      }
    }

    const nose = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.05, 0),
      pinkNoseMat
    );
    nose.scale.set(1.25, 0.85, 0.85);
    nose.position.set(0, -0.05, -0.4);
    headGroup.add(nose);

    // Tall sculpted Arctic-hare ears with icy-blue inner channels (Stitch Bunny!)
    for (const side of [-1, 1]) {
      const earGroup = new THREE.Group();
      earGroup.position.set(side * 0.17, 0.34, -0.01);
      earGroup.rotation.z = -side * 0.18;
      earGroup.rotation.x = 0.08;

      const earOuter = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.16, 0),
        bunnyWhite
      );
      earOuter.scale.set(0.68, 2.35, 0.42);
      earOuter.position.set(0, 0.3, 0);
      earGroup.add(earOuter);

      const earInner = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.11, 0),
        innerEarFrost
      );
      earInner.scale.set(0.58, 2.05, 0.25);
      earInner.position.set(0, 0.28, -0.036);
      earGroup.add(earInner);

      headGroup.add(earGroup);
    }

    this.addChibiEye(headGroup, -0.16, 0.04, -0.34, 0.072);
    this.addChibiEye(headGroup, 0.16, 0.04, -0.34, 0.072);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Big faceted cotton-puff tail
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.58, 0.44);
    const cottonTail = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.19, 0),
      bunnyWhite
    );
    tailPivot.add(cottonTail);
    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(1.06, -0.02, 0.31);
  }

  /**
   * 8. FACETED ARCTIC OWL (Stitch Match):
   * Sculpted snowy owl with chevron plumage layers, charcoal feather-bar markings,
   * thick double-wrapped deep slate-blue scarf, furrowed brow ridge over glowing
   * golden-amber owl eyes, dark hooked beak, layered feathered wings & white skate boots!
   */
  private buildArcticOwl(): void {
    const snowPlumage = this.createFacetedFurMat(0xf4f9ff, 0xd8eeff, 0.68);
    const softBelly = this.createFacetedFurMat(0xffffff, 0xe8f4ff, 0.72);
    const featherShade = this.createFacetedFurMat(0xd5e3f0, 0xb8d4ee, 0.7);
    const speckleMat = this.createFacetedFurMat(0x475569, 0x94a3b8, 0.72);
    const beakMat = new THREE.MeshPhysicalMaterial({
      color: 0x263244,
      roughness: 0.28,
      clearcoat: 0.45,
      flatShading: true,
    });
    const amberIrisMat = new THREE.MeshPhysicalMaterial({
      color: 0xf5c542,
      emissive: 0xc28612,
      emissiveIntensity: 0.35,
      roughness: 0.16,
      clearcoat: 0.85,
    });

    // White laced skate boots matching Stitch Arctic Owl portrait!
    const { leftRig, rightRig } = this.addCurvedSkates(0.68, true, 0xdbe8f5);

    const legGeo = new THREE.CylinderGeometry(0.07, 0.065, 0.14, 6);
    for (const rig of [leftRig, rightRig]) {
      const leg = new THREE.Mesh(legGeo, snowPlumage);
      leg.position.set(0, 0.35, 0.01);
      rig.add(leg);
    }

    // Plump faceted oval owl torso
    const bodyProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.26, 0.05),
      new THREE.Vector2(0.44, 0.22),
      new THREE.Vector2(0.48, 0.42),
      new THREE.Vector2(0.43, 0.64),
      new THREE.Vector2(0.35, 0.8),
      new THREE.Vector2(0.18, 0.9),
      new THREE.Vector2(0.0, 0.92),
    ];
    const body = new THREE.Mesh(
      new THREE.LatheGeometry(bodyProfile, 10),
      snowPlumage
    );
    body.position.set(0, 0.28, 0);
    body.scale.set(1.04, 1.0, 0.96);
    this.modelHost.add(body);

    // Sculpted snowy-owl charcoal plumage bar markings across back
    const speckleGeo = new THREE.OctahedronGeometry(0.06, 0);
    const backSpeckles: Array<[number, number, number]> = [
      [-0.17, 0.86, 0.37],
      [0.17, 0.86, 0.37],
      [0.0, 0.76, 0.43],
      [-0.21, 0.65, 0.39],
      [0.21, 0.65, 0.39],
      [-0.11, 0.54, 0.41],
      [0.11, 0.54, 0.41],
    ];
    for (const [sx, sy, sz] of backSpeckles) {
      const sp = new THREE.Mesh(speckleGeo, speckleMat);
      sp.scale.set(1.5, 0.38, 0.45);
      sp.position.set(sx, sy, sz);
      this.modelHost.add(sp);
    }

    // Layered faceted owl wings with staggered flight feathers (Stitch Owl!)
    const buildWing = (side: -1 | 1): THREE.Group => {
      const wing = new THREE.Group();
      wing.position.set(side * 0.44, 0.98, 0.02);
      wing.rotation.z = side * 0.48;

      const mainWing = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.28, 0),
        snowPlumage
      );
      mainWing.scale.set(0.36, 1.4, 0.95);
      mainWing.position.set(0, -0.22, 0.04);
      wing.add(mainWing);

      // Staggered primary flight feather blades
      for (let f = 0; f < 3; f++) {
        const feather = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.14, 0),
          f === 1 ? featherShade : snowPlumage
        );
        feather.scale.set(0.25, 1.25, 0.75);
        feather.position.set(side * 0.03, -0.32 - f * 0.07, 0.1 + f * 0.04);
        feather.rotation.x = 0.2;
        wing.add(feather);
      }

      for (const yBar of [-0.16, -0.3, -0.42]) {
        const bar = new THREE.Mesh(speckleGeo, speckleMat);
        bar.scale.set(0.6, 0.36, 1.55);
        bar.position.set(side * 0.055, yBar, 0.09);
        wing.add(bar);
      }
      return wing;
    };

    const leftWing = buildWing(-1);
    const rightWing = buildWing(1);
    this.leftWingPivot = leftWing;
    this.rightWingPivot = rightWing;
    this.modelHost.add(leftWing, rightWing);

    // Wide faceted snowy-owl head with expressive sculpted brow ridge over golden eyes
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.32, -0.02);

    const head = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.41, 1),
      snowPlumage
    );
    head.scale.set(1.12, 0.94, 0.98);
    headGroup.add(head);

    // Subtle crown speckles & feathered ear tufts
    for (const side of [-1, 1]) {
      const tuft = new THREE.Mesh(
        new THREE.ConeGeometry(0.095, 0.2, 4),
        snowPlumage
      );
      tuft.scale.set(1.0, 1.0, 0.55);
      tuft.position.set(side * 0.29, 0.32, -0.01);
      tuft.rotation.z = -side * 0.54;
      headGroup.add(tuft);

      const crownBar = new THREE.Mesh(speckleGeo, speckleMat);
      crownBar.scale.set(1.25, 0.36, 0.5);
      crownBar.position.set(side * 0.14, 0.34, 0.15);
      headGroup.add(crownBar);

      // Facial disc & glowing golden-amber iris
      const disc = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.18, 1),
        softBelly
      );
      disc.scale.set(1.0, 0.98, 0.4);
      disc.position.set(side * 0.16, 0.01, -0.32);
      headGroup.add(disc);

      const iris = new THREE.Mesh(
        new THREE.SphereGeometry(0.098, 12, 10),
        amberIrisMat
      );
      iris.scale.set(1.0, 1.0, 0.5);
      iris.position.set(side * 0.16, 0.02, -0.365);
      headGroup.add(iris);

      // Expressive Stitch-style slightly furrowed snowy brow ridge!
      const brow = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.055, 0.08),
        snowPlumage
      );
      brow.position.set(side * 0.15, 0.11, -0.37);
      brow.rotation.z = side * 0.2;
      headGroup.add(brow);
    }

    this.addChibiEye(headGroup, -0.16, 0.02, -0.385, 0.056);
    this.addChibiEye(headGroup, 0.16, 0.02, -0.385, 0.056);

    // Sculpted dark hooked owl beak (matching Stitch Owl!)
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.072, 0.16, 4), beakMat);
    beak.rotation.x = -Math.PI * 0.65;
    beak.position.set(0, -0.05, -0.43);
    headGroup.add(beak);

    this.headGroup = headGroup;
    this.modelHost.add(headGroup);

    // Fanned faceted owl tail feathers
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.46, 0.44);
    const tailFeatherGeo = new THREE.OctahedronGeometry(0.14, 0);
    tailFeatherGeo.scale(0.55, 0.25, 1.45);
    for (const angle of [-0.34, 0, 0.34]) {
      const feather = new THREE.Mesh(tailFeatherGeo, snowPlumage);
      feather.position.set(Math.sin(angle) * 0.13, 0, 0.14);
      feather.rotation.y = angle;
      tailPivot.add(feather);
    }
    this.tailPivot = tailPivot;
    this.modelHost.add(tailPivot);

    this.addFlowingScarf(1.04, -0.02, 0.33);
  }

  getWorldPosition(out?: THREE.Vector3): THREE.Vector3 {
    return (out ?? new THREE.Vector3()).copy(this.worldPos);
  }

  /**
   * Triggers a graceful on-ice twizzle that turns the skater to face the camera
   * briefly before gliding back forward so players can admire the front of the model.
   */
  triggerShowcaseTwizzle(): void {
    if (this.isLoadingModel) {
      this.pendingShowcaseTwizzle = true;
      this.showcaseTwizzleTimer = 0;
      return;
    }
    this.pendingShowcaseTwizzle = false;
    this.showcaseTwizzleDuration = 2.35;
    this.showcaseTwizzleTimer = this.showcaseTwizzleDuration;
    this.showcaseTwizzleDir = this.showcaseTwizzleDir === 1 ? -1 : 1;
  }

  cancelShowcaseTwizzle(): void {
    this.pendingShowcaseTwizzle = false;
    this.showcaseTwizzleTimer = 0;
  }

  isShowcaseTwizzling(): boolean {
    return this.showcaseTwizzleTimer > 0;
  }

  /**
   * Returns the exact world-space XZ positions of the left and right skate blades
   * (following yaw, carving lean, tucking stance, and showcase twizzle rotation).
   */
  getBladeWorldPositions(): BladeWorldPositions | undefined {
    if (this.lastGroundedTrickAirborne || !this.leftFootRig || !this.rightFootRig) {
      return undefined;
    }
    return this.bladePositions;
  }

  update(dt: number, state: SkaterState, sample: SplineSample): void {
    const wx = sample.x + sample.rx * state.d;
    const wz = sample.z + sample.rz * state.d;
    this.worldPos.set(wx, 0.04, wz);
    this.root.position.copy(this.worldPos);

    this.root.rotation.set(0, -state.worldHeading, 0);

    const hasRig = this.animalRig !== null;
    const tuckPitch = hasRig ? 0 : -0.24 * state.tuckBlend;
    const tuckDropY = hasRig ? 0 : -0.05 * state.tuckBlend;
    this.bodyRig.rotation.z = -state.leanAngleRad;
    this.bodyRig.rotation.x = tuckPitch;

    if (!hasRig && this.leftFootRig && this.rightFootRig) {
      const span = state.bladeHalfSpan;
      const tb = state.tuckBlend;
      this.leftFootRig.position.set(-span, 0, -0.22 * tb);
      this.rightFootRig.position.set(span, 0, 0.24 * tb);
    }

    const glideBob = hasRig ? 0 : Math.sin(state.glidePhase) * 0.02;
    let showcaseActive = false;
    let showcaseProgress = 0;

    if (state.trickKind !== 'none' && state.trickTimer > 0) {
      const progress = 1 - state.trickTimer / Math.max(0.01, state.trickDuration);
      const jumpArc = Math.sin(progress * Math.PI);

      if (state.trickKind === 'ultimate') {
        this.spinRig.position.y = jumpArc * 2.75 + 0.1;
        this.spinRig.rotation.y = progress * Math.PI * 8;
        this.spinRig.rotation.x = Math.sin(progress * Math.PI * 2) * 0.28;
        this.spinRig.rotation.z = Math.sin(progress * Math.PI) * 0.35;

        this.trickAuraGroup.visible = true;
        this.trickRingMat.color.setHex(0xffffff);
        this.trickRingMat.opacity = jumpArc * 0.85;
        this.trickRingMesh.position.y = this.spinRig.position.y + 0.65;
        this.trickRingMesh.scale.setScalar(1.25 + jumpArc * 0.55);

        for (let i = 0; i < this.rainbowNodes.length; i++) {
          const node = this.rainbowNodes[i];
          node.visible = true;
          const angle = progress * Math.PI * 10 + (i / 7) * Math.PI * 2;
          const radius = 1.4 + jumpArc * 0.55;
          node.position.set(
            Math.cos(angle) * radius,
            this.spinRig.position.y + 0.65 + Math.sin(angle * 2) * 0.45,
            Math.sin(angle) * radius
          );
          node.rotation.y += dt * 4;
        }
      } else {
        this.spinRig.position.y = jumpArc * 1.75 + 0.08;
        this.spinRig.rotation.y = progress * Math.PI * 5;
        this.spinRig.rotation.x = Math.sin(progress * Math.PI) * 0.22;
        this.spinRig.rotation.z = 0;

        const bandColor =
          RAINBOW_BANDS[state.trickBandIndex]?.hex ?? 0xffffff;
        this.trickAuraGroup.visible = true;
        this.trickRingMat.color.setHex(bandColor);
        this.trickRingMat.opacity = jumpArc * 0.82;
        this.trickRingMesh.position.y = this.spinRig.position.y + 0.55;
        this.trickRingMesh.scale.setScalar(0.95 + jumpArc * 0.45);

        for (let i = 0; i < this.rainbowNodes.length; i++) {
          const node = this.rainbowNodes[i];
          node.visible = i < 3;
          if (node.visible) {
            (node.material as THREE.MeshBasicMaterial).color.setHex(bandColor);
            const angle = progress * Math.PI * 8 + (i / 3) * Math.PI * 2;
            node.position.set(
              Math.cos(angle) * 1.15,
              this.spinRig.position.y + 0.55,
              Math.sin(angle) * 1.15
            );
          }
        }
      }
    } else if (this.showcaseTwizzleTimer > 0) {
      this.showcaseTwizzleTimer = Math.max(0, this.showcaseTwizzleTimer - dt);
      const p =
        1 - this.showcaseTwizzleTimer / Math.max(0.01, this.showcaseTwizzleDuration);
      showcaseActive = true;
      showcaseProgress = p;
      const smooth = (u: number) => u * u * (3 - 2 * u);

      let yaw = 0;
      let lift = 0;
      let tiltZ = 0;
      if (p < 0.3) {
        // Crisp twizzle entry: 0 -> 180° (facing camera)
        const u = smooth(p / 0.3);
        yaw = u * Math.PI;
        lift = Math.sin(u * Math.PI) * 0.065;
        tiltZ = Math.sin(u * Math.PI) * 0.14 * this.showcaseTwizzleDir;
      } else if (p < 0.7) {
        // Smooth backward-glide front showcase facing the camera with playful sway
        const u = (p - 0.3) / 0.4;
        yaw = Math.PI + Math.sin(u * Math.PI * 2) * 0.14 * this.showcaseTwizzleDir;
        lift = 0.018 * Math.sin(u * Math.PI);
        tiltZ = Math.sin(u * Math.PI * 2) * 0.06 * this.showcaseTwizzleDir;
      } else {
        // Crisp twizzle exit: 180° -> 360° (back to forward glide)
        const u = smooth((p - 0.7) / 0.3);
        yaw = Math.PI + u * Math.PI;
        lift = Math.sin(u * Math.PI) * 0.065;
        tiltZ = -Math.sin(u * Math.PI) * 0.14 * this.showcaseTwizzleDir;
      }

      this.spinRig.position.y = glideBob + tuckDropY + lift;
      this.spinRig.rotation.set(0, yaw * this.showcaseTwizzleDir, tiltZ);
      this.trickAuraGroup.visible = false;
      this.trickRingMat.opacity = 0;
    } else {
      this.spinRig.position.y = glideBob + tuckDropY;
      this.spinRig.rotation.set(0, 0, 0);
      this.trickAuraGroup.visible = false;
      this.trickRingMat.opacity = 0;
    }

    // Contact shadow softens & shrinks gracefully as the skater leaps above the ice
    const heightAboveIce = Math.max(0, this.spinRig.position.y);
    const shadowScale = Math.max(0.42, 1.0 - heightAboveIce * 0.18);
    this.contactShadowMesh.scale.set(shadowScale, shadowScale, shadowScale);
    this.contactShadowMat.opacity = Math.max(0.18, 0.82 - heightAboveIce * 0.24);

    // Dynamic rippling knit cloth scarf ribbons
    const t = performance.now() * 0.001;
    for (const ribbon of this.scarfRibbons) {
      this.updateScarfRibbon(
        ribbon,
        t,
        state.speed,
        state.lateralVel,
        state.leanAngleRad
      );
    }

    if (state.activeCombo !== 'none') {
      const col = this.resolveComboColor(state);
      this.matScarf.emissive.copy(col);
      this.matScarf.emissiveIntensity = 0.46;
      for (const m of this.glbMaterials) {
        m.emissive.copy(col);
        m.emissiveIntensity = 0.14;
        m.sheenColor.copy(col);
        m.sheen = 0.9;
      }
    } else {
      this.matScarf.emissive.setHex(this.accentEmissiveHex);
      this.matScarf.emissiveIntensity = 0.24;
      for (const m of this.glbMaterials) {
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0;
        m.sheenColor.setHex(0xd8f0ff);
        m.sheen = 0.62;
      }
    }

    // Full skeletal procedural animation for rigged GLB skaters (fitted skates, inline glide, poses)
    if (this.animalRig) {
      this.skaterAnimator.update(this.animalRig, dt, state, {
        showcaseActive,
        showcaseProgress,
        timeSec: t,
      });
    }

    // Slipstream shoulder ribbons
    const slipTarget = state.isDrafting || state.catchUpActive ? 1 : 0;
    this.slipstreamBlend +=
      (slipTarget - this.slipstreamBlend) * (1 - Math.exp(-dt * 10));
    if (this.slipstreamBlend > 0.02) {
      this.slipstreamGroup.visible = true;
      const pulse = 0.78 + 0.22 * Math.sin(t * 16);
      this.slipstreamMat.opacity = this.slipstreamBlend * 0.44 * pulse;
      for (let i = 0; i < this.slipstreamStrips.length; i++) {
        const strip = this.slipstreamStrips[i];
        strip.scale.z = 0.85 + 0.3 * Math.sin(t * 14 + i * 1.6);
      }
    } else {
      this.slipstreamGroup.visible = false;
      this.slipstreamMat.opacity = 0;
    }

    if (this.headGroup) {
      this.headGroup.rotation.y = THREE.MathUtils.clamp(
        -state.lateralVel * 0.018,
        -0.25,
        0.25
      );
      this.headGroup.rotation.z =
        Math.sin(t * 2.4) * 0.03 +
        THREE.MathUtils.clamp(state.leanAngleRad * 0.2, -0.14, 0.14);
    }

    if (this.tailPivot) {
      this.tailPivot.rotation.y =
        Math.sin(t * 4.4) * 0.14 - state.lateralVel * 0.025;
      this.tailPivot.rotation.x = Math.cos(t * 3.2) * 0.05;
    }

    if (this.leftWingPivot && this.rightWingPivot) {
      const spread = state.tucking
        ? 0.2
        : 0.48 + Math.abs(state.leanAngleRad) * 0.34;
      this.leftWingPivot.rotation.z = -spread;
      this.rightWingPivot.rotation.z = spread;
    }

    // Record exact world XZ positions of left & right skate blades so WakeMesh tracks every turn & twizzle
    this.lastGroundedTrickAirborne =
      state.trickKind !== 'none' && state.trickTimer > 0;
    if (!this.lastGroundedTrickAirborne && this.leftFootRig && this.rightFootRig) {
      this.root.updateMatrixWorld(true);
      this.leftFootRig.getWorldPosition(this.leftBladeWorldPos);
      this.rightFootRig.getWorldPosition(this.rightBladeWorldPos);
      this.bladePositions.lx = this.leftBladeWorldPos.x;
      this.bladePositions.lz = this.leftBladeWorldPos.z;
      this.bladePositions.rx = this.rightBladeWorldPos.x;
      this.bladePositions.rz = this.rightBladeWorldPos.z;
    }

    this.emitSpray(state, sample);
    this.updateSprayParticles(dt);
    this.updateShieldFireAura(dt, state);
  }

  private resolveComboColor(state: SkaterState, offset = 0): THREE.Color {
    if (state.activeCombo === 'ultimate' || state.trickKind === 'ultimate') {
      const t = performance.now() * 0.001;
      const cycle = (((t * 1.45 + offset) % 7) + 7) % 7;
      const a = Math.floor(cycle);
      const b = (a + 1) % 7;
      return this.scratchColor
        .copy(this.rainbowColors[a])
        .lerp(this.rainbowColors[b], cycle - a);
    }
    if (state.activeCombo === 'same_color' && state.activeComboBand >= 0) {
      return this.scratchColor.copy(this.rainbowColors[state.activeComboBand]);
    }
    if (state.trickKind === 'same_color' && state.trickBandIndex >= 0) {
      return this.scratchColor.copy(this.rainbowColors[state.trickBandIndex]);
    }
    return this.scratchColor.setHex(0xe6f4ff);
  }

  private updateShieldFireAura(dt: number, state: SkaterState): void {
    const t = performance.now() * 0.001;
    const invincible = state.activeCombo !== 'none' && state.comboShieldTimer > 0;

    if (invincible) {
      const col = this.resolveComboColor(state);
      this.shieldRingMesh.visible = true;
      this.shieldRingMat.color.copy(col);
      const fadeOut = Math.min(1, state.comboShieldTimer / 0.7);
      this.shieldRingMat.opacity = (0.55 + 0.25 * Math.sin(t * 14)) * fadeOut;
      const pulse = 1.0 + 0.14 * Math.sin(t * 12);
      this.shieldRingMesh.scale.setScalar(pulse);

      const emitCount = 5;
      for (let i = 0; i < emitCount; i++) {
        const p = this.shieldFirePool[this.shieldFireCursor];
        this.shieldFireCursor =
          (this.shieldFireCursor + 1) % MAX_SHIELD_FIRE_PARTICLES;

        const c = this.resolveComboColor(state, i * 0.35);
        const angle = Math.random() * Math.PI * 2;
        const rad = 0.45 + Math.random() * 0.55;

        p.active = true;
        p.x = this.worldPos.x + Math.cos(angle) * rad;
        p.y = this.spinRig.position.y + 0.15 + Math.random() * 0.75;
        p.z = this.worldPos.z + Math.sin(angle) * rad;
        p.vx = (Math.random() - 0.5) * 1.4;
        p.vy = 2.4 + Math.random() * 2.2;
        p.vz = (Math.random() - 0.5) * 1.4;
        p.age = 0;
        p.maxAge = 0.3 + Math.random() * 0.22;
        p.r = c.r;
        p.g = c.g;
        p.b = c.b;
      }
    } else {
      this.shieldRingMesh.visible = false;
      this.shieldRingMat.opacity = 0;
    }

    let any = false;
    const flicker = t * 18;
    for (let i = 0; i < MAX_SHIELD_FIRE_PARTICLES; i++) {
      const p = this.shieldFirePool[i];
      if (!p.active) continue;
      any = true;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.shieldFirePositions[i * 3 + 1] = -999;
        continue;
      }

      const lifeT = p.age / p.maxAge;
      const dance = Math.sin(flicker + i * 1.7) * 1.2;
      p.x += (p.vx + dance) * dt;
      p.y += p.vy * dt;
      p.z += (p.vz + Math.cos(flicker + i * 1.3) * 1.2) * dt;

      this.shieldFirePositions[i * 3] = p.x;
      this.shieldFirePositions[i * 3 + 1] = p.y;
      this.shieldFirePositions[i * 3 + 2] = p.z;

      const fade = 1 - lifeT * lifeT;
      const hot = Math.max(0, 1 - lifeT * 3.0) * 0.4;
      this.shieldFireColors[i * 3] = Math.min(1, p.r + hot) * fade;
      this.shieldFireColors[i * 3 + 1] = Math.min(1, p.g + hot) * fade;
      this.shieldFireColors[i * 3 + 2] = Math.min(1, p.b + hot) * fade;
    }

    if (any) {
      this.shieldFireGeo.attributes.position.needsUpdate = true;
      this.shieldFireGeo.attributes.color.needsUpdate = true;
    }
  }

  private emitSpray(state: SkaterState, sample: SplineSample): void {
    const inCombo = state.activeCombo !== 'none';
    let count = 0;

    if (state.trickKind === 'ultimate') {
      count = 6;
    } else if (state.trickKind === 'same_color') {
      count = 4;
    } else if (inCombo) {
      count = state.carveIntensity > 0.35 || state.inSnowBank ? 5 : 3;
    } else if (state.inSnowBank) {
      count = 5;
    } else if (state.carveIntensity > 0.35) {
      count = 3;
    } else if (state.speed > 12 && Math.random() < 0.65) {
      // Crisp crystalline ice-shaving sparkles behind blades (like Aurora Sprint!)
      count = 1;
    }

    // Backward direction along the skater's blades (local +Z -> rear heel tip of each skate)
    const backX = -Math.sin(state.worldHeading);
    const backZ = Math.cos(state.worldHeading);
    const hasBlades = !this.lastGroundedTrickAirborne && Boolean(this.leftFootRig && this.rightFootRig);
    const heelBackDist = 0.36;

    for (let i = 0; i < count; i++) {
      const p = this.sprayPool[this.sprayCursor];
      this.sprayCursor = (this.sprayCursor + 1) % MAX_SPRAY_PARTICLES;

      const c =
        inCombo || state.trickKind !== 'none'
          ? this.resolveComboColor(state, i * 0.25)
          : this.scratchColor.setHex(0xdaf0ff);

      const spread =
        state.trickKind !== 'none'
          ? 1.8
          : inCombo
            ? 1.05
            : state.inSnowBank
              ? 1.3
              : 0.65;
      p.active = true;
      if (state.trickKind !== 'none') {
        p.x = this.worldPos.x + (Math.random() - 0.5) * 0.55;
        p.y = this.spinRig.position.y + 0.22 + Math.random() * 0.25;
        p.z = this.worldPos.z + (Math.random() - 0.5) * 0.55;
      } else if (hasBlades) {
        const useLeft = (this.sprayCursor & 1) === 0;
        const bx = useLeft ? this.bladePositions.lx : this.bladePositions.rx;
        const bz = useLeft ? this.bladePositions.lz : this.bladePositions.rz;
        p.x = bx + backX * heelBackDist + (Math.random() - 0.5) * 0.08;
        p.y = 0.03 + Math.random() * 0.07;
        p.z = bz + backZ * heelBackDist + (Math.random() - 0.5) * 0.08;
      } else {
        p.x = this.worldPos.x + backX * heelBackDist + (Math.random() - 0.5) * 0.16;
        p.y = 0.03 + Math.random() * 0.07;
        p.z = this.worldPos.z + backZ * heelBackDist + (Math.random() - 0.5) * 0.16;
      }
      p.vx =
        backX * (2.2 + Math.random() * 4.0) +
        sample.rx * (Math.random() - 0.5) * spread * 4.2;
      p.vy =
        state.trickKind !== 'none'
          ? 1.0 + Math.random() * 3.2
          : (inCombo ? 0.68 : 0.72) + Math.random() * 1.15;
      p.vz =
        backZ * (2.2 + Math.random() * 4.0) +
        sample.rz * (Math.random() - 0.5) * spread * 4.2;
      p.age = 0;
      p.maxAge = state.trickKind !== 'none' ? 0.65 : inCombo ? 0.54 : 0.38;
      p.r =
        inCombo || state.trickKind !== 'none'
          ? Math.min(1, c.r * 0.85 + 0.15)
          : c.r;
      p.g =
        inCombo || state.trickKind !== 'none'
          ? Math.min(1, c.g * 0.85 + 0.15)
          : c.g;
      p.b =
        inCombo || state.trickKind !== 'none'
          ? Math.min(1, c.b * 0.85 + 0.15)
          : c.b;
    }
  }

  private updateSprayParticles(dt: number): void {
    let any = false;
    for (let i = 0; i < MAX_SPRAY_PARTICLES; i++) {
      const p = this.sprayPool[i];
      if (!p.active) continue;
      any = true;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.sprayPositions[i * 3 + 1] = -999;
        continue;
      }
      p.vy -= 8.0 * dt;
      p.x += p.vx * dt;
      p.y = Math.max(0.03, p.y + p.vy * dt);
      p.z += p.vz * dt;

      this.sprayPositions[i * 3] = p.x;
      this.sprayPositions[i * 3 + 1] = p.y;
      this.sprayPositions[i * 3 + 2] = p.z;
      this.sprayColors[i * 3] = p.r;
      this.sprayColors[i * 3 + 1] = p.g;
      this.sprayColors[i * 3 + 2] = p.b;
    }
    if (any) {
      this.sprayGeo.attributes.position.needsUpdate = true;
      this.sprayGeo.attributes.color.needsUpdate = true;
    }
  }
}
