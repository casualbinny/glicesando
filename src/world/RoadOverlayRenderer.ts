import * as THREE from 'three';
import { RoadSegmentPayload } from '../net/protocol';
import { RiverSpline, SplineSample } from './RiverSpline';

const MAX_BOOST_STRIPS = 48;
const MAX_PULSE_RINGS = 24;

/**
 * Renders shared Host-authoritative `RoadSegmentPayload` lookahead elements
 * directly onto the frozen river surface:
 * - Mids-driven speed-boost strips (`boostLane`, `boostStrength`)
 * - Bass-beat pulse rings (`bassPulse`)
 * - Treble-driven shimmer glow intensity (`trebleEnergy`)
 */
export class RoadOverlayRenderer {
  private readonly spline: RiverSpline;
  private readonly scene: THREE.Scene;
  private readonly group = new THREE.Group();

  private readonly boostMeshes: THREE.Mesh[] = [];
  private readonly pulseMeshes: THREE.Mesh[] = [];
  private readonly boostGeo: THREE.PlaneGeometry;
  private readonly pulseGeo: THREE.RingGeometry;
  private readonly scratchSample: SplineSample = {
    s: 0,
    x: 0,
    z: 0,
    tx: 0,
    tz: -1,
    rx: 1,
    rz: 0,
    heading: 0,
    curvature: 0,
    halfWidth: 16,
  };

  constructor(spline: RiverSpline, scene: THREE.Scene) {
    this.spline = spline;
    this.scene = scene;

    // Unit plane oriented flat on XZ (width 1, length 1)
    this.boostGeo = new THREE.PlaneGeometry(1, 1);
    this.boostGeo.rotateX(-Math.PI / 2);

    this.pulseGeo = new THREE.RingGeometry(0.76, 1.0, 28);
    this.pulseGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < MAX_BOOST_STRIPS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x5ce1ff,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.boostGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.boostMeshes.push(mesh);
    }

    for (let i = 0; i < MAX_PULSE_RINGS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xf472b6,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.pulseGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.pulseMeshes.push(mesh);
    }

    this.scene.add(this.group);
  }

  hideAll(): void {
    for (const m of this.boostMeshes) m.visible = false;
    for (const m of this.pulseMeshes) m.visible = false;
  }

  update(
    segments: readonly RoadSegmentPayload[],
    skaterS: number,
    chorusFactor: number,
    localTreble = 0
  ): void {
    let boostIdx = 0;
    let pulseIdx = 0;

    for (const seg of segments) {
      const midS = (seg.zStart + seg.zEnd) * 0.5;
      if (midS < skaterS - 25 || midS > skaterS + 230) continue;

      const sample = this.spline.sample(midS, chorusFactor, this.scratchSample);
      const segLen = Math.max(2, seg.zEnd - seg.zStart);

      if (
        seg.boostLane !== -1 &&
        seg.boostStrength > 0.05 &&
        boostIdx < MAX_BOOST_STRIPS
      ) {
        const mesh = this.boostMeshes[boostIdx++];
        const lateralOffset = seg.boostLane * (sample.halfWidth * 0.85);
        mesh.position.set(
          sample.x + sample.rx * lateralOffset,
          0.045,
          sample.z + sample.rz * lateralOffset
        );
        mesh.rotation.set(0, -sample.heading, 0);
        const stripWidth = 2.6 + seg.boostStrength * 1.4;
        mesh.scale.set(stripWidth, 1, segLen * 0.92);

        const mat = mesh.material as THREE.MeshBasicMaterial;
        const shimmer = Math.min(1, seg.trebleEnergy * 0.6 + localTreble * 0.4);
        mat.color.setHSL(0.53 - shimmer * 0.08, 0.95, 0.58 + shimmer * 0.18);
        mat.opacity = 0.28 + seg.boostStrength * 0.42;
        mesh.visible = true;
      }

      if (seg.bassPulse && pulseIdx < MAX_PULSE_RINGS) {
        const ring = this.pulseMeshes[pulseIdx++];
        ring.position.set(sample.x, 0.055, sample.z);
        ring.rotation.set(0, -sample.heading, 0);
        const radius = Math.min(sample.halfWidth * 0.68, seg.riverWidth * 0.26);
        ring.scale.set(radius, 1, radius);
        const mat = ring.material as THREE.MeshBasicMaterial;
        mat.opacity = 0.35 + seg.trebleEnergy * 0.25;
        ring.visible = true;
      }
    }

    for (let i = boostIdx; i < MAX_BOOST_STRIPS; i++) {
      this.boostMeshes[i].visible = false;
    }
    for (let i = pulseIdx; i < MAX_PULSE_RINGS; i++) {
      this.pulseMeshes[i].visible = false;
    }
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.boostGeo.dispose();
    this.pulseGeo.dispose();
    for (const m of this.boostMeshes) {
      (m.material as THREE.Material).dispose();
    }
    for (const m of this.pulseMeshes) {
      (m.material as THREE.Material).dispose();
    }
  }
}
