/**
 * Shared NACA 4-digit airfoil profile generator.
 *
 * Used by both bladeGeometry.ts (Three.js preview) and stepExport.ts (STEP/BRep),
 * ensuring the 3D model and the exported CAD file use the exact same airfoil shape.
 *
 * Default parameters match NACA 4412 (the airfoil used in the BEM polar data).
 */

export interface AirfoilPoint {
  x: number; // chordwise, 0 = LE, 1 = TE (normalised) or scaled by chord
  y: number; // thickness direction
}

export interface AirfoilProfile {
  upper: AirfoilPoint[];
  lower: AirfoilPoint[];
}

/** NACA 4412 constants — must stay in sync with polar data */
export const NACA4412 = {
  camber: 0.04,
  camberPos: 0.4,
  thickness: 0.12,
} as const;

/**
 * Generate a NACA 4-digit airfoil profile.
 *
 * @param chord      Chord length (output coordinates scaled by this value; pass 1 for normalised)
 * @param points     Number of points per surface (upper/lower)
 * @param camber     Max camber as fraction of chord (default 0.04 = NACA 4xxx)
 * @param camberPos  Chordwise position of max camber (default 0.4 = NACA x4xx)
 * @param thickness  Max thickness as fraction of chord (default 0.12 = NACA xx12)
 */
export function nacaProfile(
  chord: number = 1,
  points: number = 40,
  camber: number = NACA4412.camber,
  camberPos: number = NACA4412.camberPos,
  thickness: number = NACA4412.thickness,
): AirfoilProfile {
  const upper: AirfoilPoint[] = [];
  const lower: AirfoilPoint[] = [];

  for (let i = 0; i <= points; i++) {
    const x = i / points;

    // Thickness distribution (NACA 4-digit)
    const yt =
      (thickness / 0.2) *
      (0.2969 * Math.sqrt(x) -
        0.126 * x -
        0.3516 * x * x +
        0.2843 * x * x * x -
        0.1015 * x * x * x * x);

    // Camber line and its derivative
    let yc: number, dyc: number;
    if (x < camberPos) {
      yc = (camber / (camberPos * camberPos)) * (2 * camberPos * x - x * x);
      dyc = ((2 * camber) / (camberPos * camberPos)) * (camberPos - x);
    } else {
      yc =
        (camber / ((1 - camberPos) * (1 - camberPos))) *
        (1 - 2 * camberPos + 2 * camberPos * x - x * x);
      dyc = ((2 * camber) / ((1 - camberPos) * (1 - camberPos))) * (camberPos - x);
    }

    const theta = Math.atan(dyc);
    upper.push({
      x: (x - yt * Math.sin(theta)) * chord,
      y: (yc + yt * Math.cos(theta)) * chord,
    });
    lower.push({
      x: (x + yt * Math.sin(theta)) * chord,
      y: (yc - yt * Math.cos(theta)) * chord,
    });
  }

  return { upper, lower };
}

/**
 * Return a closed-loop contour (upper surface LE→TE, then lower surface TE→LE).
 * Suitable for lofting / extrusion.
 */
export function profileContour(
  chord: number = 1,
  points: number = 40,
  camber: number = NACA4412.camber,
  camberPos: number = NACA4412.camberPos,
  thickness: number = NACA4412.thickness,
): AirfoilPoint[] {
  const { upper, lower } = nacaProfile(chord, points, camber, camberPos, thickness);
  return [...upper, ...lower.slice().reverse()];
}
