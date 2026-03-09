/**
 * Parametric hub geometry for axial fans.
 *
 * Generates a hub body as a surface of revolution with:
 *   - Ellipsoidal nose cone (upstream, facing incoming air)
 *   - Cylindrical motor section
 *   - Tapered tail cone (downstream)
 *   - Blade root fillet shoulders
 *
 * Cross-section (half, looking from side):
 *
 *   airflow →
 *
 *        nose cone      motor section       tail cone
 *           ╭─────────────────────────────────╮
 *          ╱  blade root fillets here          ╲
 *     ────╱─────────────────────────────────────╲────
 *        ╲                                      ╱
 *         ╰─────────────────────────────────────╯
 *
 * For inline fans, the motor section is longer.
 * For panel fans, the tail is shorter.
 */

import * as THREE from 'three';
import { BladeParams, StatorParams } from '../types';
import { computeBladeSection } from './bladeSections';

export interface HubProfile {
  /** Profile points for LatheGeometry: (radius, y_axial) */
  points: THREE.Vector2[];
  /** Axial extent of the blade mounting zone [yMin, yMax] in metres */
  bladeZone: [number, number];
  /** Hub outer radius in metres */
  hubRadius: number;
  /** Total axial length in metres */
  totalLength: number;
}

/**
 * Compute the axial extent of the blade root section.
 * This determines where the hub cylinder needs to be.
 */
function bladeRootAxialExtent(params: BladeParams): [number, number] {
  const rootSection = computeBladeSection(0, params, 10);
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const pt of rootSection.points) {
    if (pt.y < yMin) yMin = pt.y;
    if (pt.y > yMax) yMax = pt.y;
  }
  return [yMin, yMax];
}

/**
 * Generate hub profile for LatheGeometry.
 * When stator params are provided, extends the hub through the stator zone.
 */
export function computeHubProfile(params: BladeParams, stator?: StatorParams): HubProfile {
  const diamM = params.diameter / 1000;
  const hubRadius = (diamM * params.hubRatio) / 2;

  // Blade root axial extent (determines motor section length)
  const [bladeYMin, bladeYMax] = bladeRootAxialExtent(params);
  const bladeAxialSpan = bladeYMax - bladeYMin;

  // Hub proportions
  const noseLength = hubRadius * 1.2;           // ellipsoidal nose
  const motorLength = Math.max(bladeAxialSpan * 1.4, hubRadius * 0.8); // motor section

  // Position: blade zone centred on the motor section
  const bladeMidY = (bladeYMin + bladeYMax) / 2;
  const motorMidY = bladeMidY;
  const motorStartY = motorMidY - motorLength / 2;
  const motorEndY = motorMidY + motorLength / 2;
  const noseStartY = motorStartY - noseLength;

  const pts: THREE.Vector2[] = [];

  // Nose tip (y = noseStartY, r = 0)
  pts.push(new THREE.Vector2(0, noseStartY));

  // Nose cone: half-ellipse from tip to motor section
  const noseSegs = 12;
  for (let i = 1; i <= noseSegs; i++) {
    const t = i / noseSegs;
    const angle = t * Math.PI / 2; // 0 → π/2
    const r = hubRadius * Math.sin(angle);
    const y = noseStartY + noseLength * (1 - Math.cos(angle));
    pts.push(new THREE.Vector2(r, y));
  }

  // Motor section (straight cylinder at hubRadius)
  const motorSegs = 4;
  for (let i = 1; i <= motorSegs; i++) {
    const t = i / motorSegs;
    const y = motorStartY + t * motorLength;
    pts.push(new THREE.Vector2(hubRadius, y));
  }

  if (stator?.enabled) {
    // Extended hub: gap → stator support section → tail cone
    const gapLength = (stator.axialGap / 1000);
    const statorChordM = stator.chord / 1000;
    const statorSectionLength = statorChordM * 1.2;
    const tailLength = hubRadius * 0.7;
    const tailCapR = hubRadius * 0.25;

    // Gap section (cylinder continues through gap)
    const gapSegs = 2;
    for (let i = 1; i <= gapSegs; i++) {
      const t = i / gapSegs;
      const y = motorEndY + t * gapLength;
      pts.push(new THREE.Vector2(hubRadius, y));
    }

    // Stator support ring section (slightly wider to show stator mount)
    const statorStartY = motorEndY + gapLength;
    const statorRingR = hubRadius * 1.02;
    const statorSegs = 4;
    for (let i = 0; i <= statorSegs; i++) {
      const t = i / statorSegs;
      const y = statorStartY + t * statorSectionLength;
      const r = i === 0 || i === statorSegs ? hubRadius : statorRingR;
      pts.push(new THREE.Vector2(r, y));
    }

    // Tail cone after stator
    const statorEndY = statorStartY + statorSectionLength;
    const tailEndY = statorEndY + tailLength;
    const tailSegs = 8;
    for (let i = 1; i <= tailSegs; i++) {
      const t = i / tailSegs;
      const blend = (1 - Math.cos(t * Math.PI)) / 2;
      const r = hubRadius * (1 - blend) + tailCapR * blend;
      const y = statorEndY + t * tailLength;
      pts.push(new THREE.Vector2(r, y));
    }

    pts.push(new THREE.Vector2(0, tailEndY + tailCapR * 0.5));

    return {
      points: pts,
      bladeZone: [bladeYMin, bladeYMax],
      hubRadius,
      totalLength: tailEndY + tailCapR * 0.5 - noseStartY,
    };
  }

  // Standard tail cone (no stator)
  const tailLength = hubRadius * 0.9;
  const tailCapR = hubRadius * 0.25;
  const tailEndY = motorEndY + tailLength;
  const tailSegs = 8;
  for (let i = 1; i <= tailSegs; i++) {
    const t = i / tailSegs;
    const blend = (1 - Math.cos(t * Math.PI)) / 2;
    const r = hubRadius * (1 - blend) + tailCapR * blend;
    const y = motorEndY + t * tailLength;
    pts.push(new THREE.Vector2(r, y));
  }

  pts.push(new THREE.Vector2(0, tailEndY + tailCapR * 0.5));

  return {
    points: pts,
    bladeZone: [bladeYMin, bladeYMax],
    hubRadius,
    totalLength: tailEndY + tailCapR * 0.5 - noseStartY,
  };
}

/**
 * Generate Three.js hub mesh.
 */
export function generateHubMesh(params: BladeParams, stator?: StatorParams): THREE.LatheGeometry {
  const profile = computeHubProfile(params, stator);
  return new THREE.LatheGeometry(profile.points, 48);
}

/**
 * Compute the axial position where stator vanes begin.
 * This is the rotor blade trailing-edge Y + axial gap.
 */
export function statorAxialOffset(params: BladeParams, stator: StatorParams): number {
  const [, bladeYMax] = bladeRootAxialExtent(params);
  return bladeYMax + (stator.axialGap / 1000);
}

/**
 * Generate blade root fillet geometry.
 *
 * Creates a small concave fillet at the base of each blade where it
 * meets the hub surface. This is both structurally important (stress
 * concentration) and aerodynamically beneficial (reduces horseshoe vortex).
 */
export function generateBladeFillets(
  params: BladeParams,
): THREE.BufferGeometry | null {
  const diamM = params.diameter / 1000;
  const hubRadius = (diamM * params.hubRatio) / 2;
  const rootSection = computeBladeSection(0, params, 10);

  // Fillet radius: ~15% of root chord
  const filletR = rootSection.chord * 0.15;
  if (filletR < 0.0005) return null; // too small to see

  const vertices: number[] = [];
  const indices: number[] = [];

  // For each blade root profile point, create a small fillet arc
  // going from the blade surface down to the hub
  const filletSegs = 6;
  const nPts = rootSection.points.length;

  for (let p = 0; p < nPts; p++) {
    const pt = rootSection.points[p];
    // Fillet goes from blade point radially inward to hub
    for (let f = 0; f <= filletSegs; f++) {
      const t = f / filletSegs;
      const angle = t * Math.PI / 2;
      // Arc from blade surface toward hub
      const rOffset = filletR * (1 - Math.cos(angle));
      const yOffset = filletR * Math.sin(angle);
      vertices.push(
        pt.x,
        pt.y - yOffset * Math.sign(pt.y || 0.001),
        hubRadius + rOffset,
      );
    }
  }

  // Connect fillet strips between adjacent profile points
  for (let p = 0; p < nPts - 1; p++) {
    for (let f = 0; f < filletSegs; f++) {
      const a = p * (filletSegs + 1) + f;
      const b = a + 1;
      const c = (p + 1) * (filletSegs + 1) + f;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
