/**
 * Airfoil polar database and interpolation engine.
 *
 * Stores Cl/Cd data indexed by Reynolds number and angle of attack.
 * Uses bilinear interpolation between stored data points.
 * Falls back to thin-airfoil theory + flat-plate drag below minimum Re.
 *
 * Supports multiple surface finish classes (clean, injection mold, FDM),
 * each with separate Xfoil-generated polar tables.
 */

export interface AirfoilPolar {
  name: string;
  reNumbers: number[];      // sorted ascending
  alphas: number[];          // sorted ascending, degrees
  cl: number[][];            // cl[reIdx][alphaIdx]
  cd: number[][];            // cd[reIdx][alphaIdx]
  clMax: number[];           // per Re
  alphaStall: number[];      // per Re, degrees
}

export interface PolarResult {
  cl: number;
  cd: number;
  stalled: boolean;
}

/**
 * Bilinear interpolation of airfoil polar data.
 */
export function interpolatePolar(
  polar: AirfoilPolar,
  re: number,
  alphaDeg: number,
): PolarResult {
  // Clamp Re to table range
  const reMin = polar.reNumbers[0];
  const reMax = polar.reNumbers[polar.reNumbers.length - 1];

  // Below minimum table Re: use analytical fallback
  if (re < reMin * 0.8) {
    return thinAirfoilFallback(re, alphaDeg);
  }

  const reClamped = Math.max(reMin, Math.min(reMax, re));
  const alphaClamped = Math.max(polar.alphas[0], Math.min(polar.alphas[polar.alphas.length - 1], alphaDeg));

  // Find bounding Re indices
  const reIdx = findBoundingIndex(polar.reNumbers, reClamped);
  const alphaIdx = findBoundingIndex(polar.alphas, alphaClamped);

  const re0 = polar.reNumbers[reIdx.lo];
  const re1 = polar.reNumbers[reIdx.hi];
  const a0 = polar.alphas[alphaIdx.lo];
  const a1 = polar.alphas[alphaIdx.hi];

  const tRe = re0 === re1 ? 0 : (reClamped - re0) / (re1 - re0);
  const tA = a0 === a1 ? 0 : (alphaClamped - a0) / (a1 - a0);

  // Bilinear interpolation for Cl
  const cl00 = polar.cl[reIdx.lo][alphaIdx.lo];
  const cl01 = polar.cl[reIdx.lo][alphaIdx.hi];
  const cl10 = polar.cl[reIdx.hi][alphaIdx.lo];
  const cl11 = polar.cl[reIdx.hi][alphaIdx.hi];
  const cl = (1 - tRe) * ((1 - tA) * cl00 + tA * cl01) + tRe * ((1 - tA) * cl10 + tA * cl11);

  // Bilinear interpolation for Cd
  const cd00 = polar.cd[reIdx.lo][alphaIdx.lo];
  const cd01 = polar.cd[reIdx.lo][alphaIdx.hi];
  const cd10 = polar.cd[reIdx.hi][alphaIdx.lo];
  const cd11 = polar.cd[reIdx.hi][alphaIdx.hi];
  const cd = (1 - tRe) * ((1 - tA) * cd00 + tA * cd01) + tRe * ((1 - tA) * cd10 + tA * cd11);

  // Check stall
  const stallAlpha = (1 - tRe) * polar.alphaStall[reIdx.lo] + tRe * polar.alphaStall[reIdx.hi];
  const stalled = alphaDeg > stallAlpha;

  return { cl, cd, stalled };
}

/**
 * Thin airfoil theory + flat plate drag for very low Re.
 */
function thinAirfoilFallback(re: number, alphaDeg: number): PolarResult {
  const alphaRad = (alphaDeg * Math.PI) / 180;
  const reEff = Math.max(re, 500);

  // Thin airfoil: Cl = 2π·α with viscous correction
  const viscousCorr = Math.min(1, Math.sqrt(reEff / 50000));
  let cl = 2 * Math.PI * alphaRad * viscousCorr;

  // Add ~0.4 camber Cl offset for NACA 44xx
  cl += 0.4 * viscousCorr;

  // Stall at lower alpha for low Re
  const stallAlpha = 6 + 6 * Math.min(reEff / 50000, 1); // 6°–12°
  const stalled = alphaDeg > stallAlpha;
  if (stalled) {
    const overStall = alphaDeg - stallAlpha;
    cl *= Math.max(0.3, 1 - overStall * 0.08);
  }

  // Drag: laminar flat plate + form drag + separation
  const cfLam = 1.328 / Math.sqrt(reEff);
  const formDrag = 0.012; // NACA 4412 form factor
  let cd = 2 * cfLam + formDrag;
  if (stalled) {
    cd += 0.02 * (alphaDeg - stallAlpha);
  }

  return { cl, cd, stalled };
}

export type SurfaceFinish = 'clean' | 'injection_mold' | 'fdm_fine' | 'fdm_coarse';

/** Registry of polars by surface finish. Populated lazily on first access. */
const polarRegistry: Partial<Record<SurfaceFinish, AirfoilPolar>> = {};

/**
 * Register a polar for a surface finish class.
 * Called by the polar modules on import.
 */
export function registerPolar(finish: SurfaceFinish, polar: AirfoilPolar): void {
  polarRegistry[finish] = polar;
}

/**
 * Get the polar for a surface finish class.
 * Falls back to 'clean' if the requested finish is not available.
 */
export function getPolar(finish: SurfaceFinish): AirfoilPolar | null {
  return polarRegistry[finish] ?? polarRegistry['clean'] ?? null;
}

function findBoundingIndex(arr: number[], val: number): { lo: number; hi: number } {
  if (val <= arr[0]) return { lo: 0, hi: 0 };
  if (val >= arr[arr.length - 1]) return { lo: arr.length - 1, hi: arr.length - 1 };
  for (let i = 0; i < arr.length - 1; i++) {
    if (val >= arr[i] && val <= arr[i + 1]) {
      return { lo: i, hi: i + 1 };
    }
  }
  return { lo: arr.length - 1, hi: arr.length - 1 };
}
