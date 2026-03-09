/**
 * Renderer-independent blade section geometry.
 *
 * Computes 3D blade cross-sections at radial stations using the shared
 * airfoil profile. Used by both bladeGeometry.ts (Three.js) and
 * stepExport.ts (STEP via opencascade.js) to guarantee geometric consistency.
 */

import { BladeParams } from '../types';
import { profileContour, AirfoilPoint } from './airfoilProfile';

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface BladeSectionResult {
  /** Closed-loop 3D points of the blade cross-section */
  points: Point3D[];
  /** Radial position in metres */
  radius: number;
  /** Local chord in metres */
  chord: number;
  /** Local pitch angle in radians */
  pitchRad: number;
}

/**
 * Compute blade section at a normalised radial station.
 *
 * @param r      Normalised radial position 0 (hub) to 1 (tip)
 * @param params Blade parameters
 * @param profilePts Number of points per airfoil surface (default 40 for STEP, 20 for preview)
 */
export function computeBladeSection(
  r: number,
  params: BladeParams,
  profilePts: number = 40,
): BladeSectionResult {
  const diamM = params.diameter / 1000;
  const hubRadius = (diamM * params.hubRatio) / 2;
  const tipRadius = diamM / 2;
  const radius = hubRadius + r * (tipRadius - hubRadius);

  // Chord varies with taper (non-linear tip taper)
  const tipTaperExp = params.tipTaperExp ?? 1.0;
  const taperFactor = Math.max(1 - (params.taper / 100) * Math.pow(r, tipTaperExp), 0.1);
  const chordAtR = (params.chord / 1000) * taperFactor;

  // Free-vortex twist (matches BEM localBladeAngle)
  const vAxialEst = 3.0;
  const omegaEst = (1500 * 2 * Math.PI) / 60;
  const r75 = hubRadius + 0.75 * (tipRadius - hubRadius);
  const phi75 = Math.atan2(vAxialEst, omegaEst * r75);
  const phiHere = Math.atan2(vAxialEst, omegaEst * radius);
  const pitchRef = (params.pitchAngle * Math.PI) / 180;
  const freeVortexAngle = pitchRef + (phiHere - phi75);

  // Twist bias: mirror BEM localBladeAngle bias
  const bias = params.twistBias ?? 0;
  const biasOffset = bias * 5 * (Math.PI / 180) * (0.5 - r);
  const pitchRad = freeVortexAngle + biasOffset;

  // Sweep offset
  const sweepOffset = (params.sweep / 100) * chordAtR * 0.5 * r;

  // Generate NACA 4412 profile (shared module)
  const contour = profileContour(chordAtR, profilePts);
  const points: Point3D[] = [];

  for (const ap of contour) {
    const x = ap.x - chordAtR / 2; // centre chord at origin
    const y = ap.y;
    // Pitch rotation
    const tangent = x * Math.cos(pitchRad) - y * Math.sin(pitchRad);
    const axial = x * Math.sin(pitchRad) + y * Math.cos(pitchRad);
    // Map: tangent→X, axial→Y (fan axis), radial→Z
    points.push({ x: tangent + sweepOffset, y: axial, z: radius });
  }

  return { points, radius, chord: chordAtR, pitchRad };
}

/**
 * Compute all blade sections for a complete blade.
 */
export function computeAllSections(
  params: BladeParams,
  stations: number = 12,
  profilePts: number = 40,
): BladeSectionResult[] {
  const sections: BladeSectionResult[] = [];
  for (let i = 0; i <= stations; i++) {
    sections.push(computeBladeSection(i / stations, params, profilePts));
  }
  return sections;
}
