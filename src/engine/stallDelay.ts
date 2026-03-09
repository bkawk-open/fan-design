/**
 * Du-Selig 3D stall delay correction for rotating blades.
 *
 * On a rotating blade, Coriolis and centrifugal forces in the boundary
 * layer delay flow separation compared to the 2D (wind tunnel) case.
 * The effect is strongest at inboard stations where the local
 * chord-to-radius ratio (c/r) is large, and fades toward the tip.
 *
 * Reference:
 *   Du, Z. & Selig, M. S. (1998). "A 3-D stall-delay model for
 *   horizontal axis wind turbine performance prediction."
 *   AIAA-98-0021.
 *
 * This module uses the simplified practical form of the Du-Selig
 * correction factors:
 *
 *   f_l = 0.5 * (c/r)^2       lift correction factor, capped at 0.3
 *   f_d = 0.25 * (c/r)^2      drag correction factor, capped at 0.15
 *
 *   Cl_corrected = Cl_2D + f_l * (Cl_inviscid - Cl_2D)
 *   Cd_corrected = Cd_2D - f_d * (Cd_2D - Cd_zero)
 *
 * where Cl_inviscid comes from thin-airfoil theory for the NACA 4412
 * (zero-lift angle = -4 deg) and Cd_zero is the minimum profile drag
 * at the local Reynolds number.
 */

/** Parameters describing the local blade station geometry and flow. */
export interface StallDelayParams {
  /** Local chord length (m). */
  chord: number;
  /** Local radial position from the rotation axis (m). */
  radius: number;
  /** Angle of attack (degrees). */
  alpha: number;
  /** Reynolds number based on local chord and relative velocity. */
  re: number;
}

/** Zero-lift angle of attack for the NACA 4412 airfoil (degrees). */
const ALPHA_ZERO_LIFT = -4;

/** Minimum c/r below which rotational effects are negligible. */
const CR_THRESHOLD = 0.05;

/** Maximum lift correction factor (prevents over-correction at root). */
const FL_MAX = 0.3;

/** Maximum drag correction factor. */
const FD_MAX = 0.15;

/**
 * Estimate the minimum profile drag coefficient at a given Re.
 *
 * Uses the same empirical model as the NACA 4412 polar generator:
 * Cd_min = 0.008 + 0.015 / sqrt(Re / 100 000), with a floor on the
 * denominator to avoid division by zero at very low Re.
 */
function estimateCdMin(re: number): number {
  const reNorm = re / 100_000;
  return 0.010 + 0.015 / Math.sqrt(Math.max(reNorm, 0.05));
}

/**
 * Inviscid (potential-flow) lift coefficient from thin-airfoil theory.
 *
 * Cl_inviscid = 2 * pi * (alpha - alpha_0) where alpha is in radians.
 * For the NACA 4412, alpha_0 = -4 deg.
 */
function clInviscid(alphaDeg: number): number {
  const alphaEffRad = ((alphaDeg - ALPHA_ZERO_LIFT) * Math.PI) / 180;
  return 2 * Math.PI * alphaEffRad;
}

/**
 * Apply the Du-Selig 3D stall delay correction to 2D airfoil polars.
 *
 * Blends the 2D Cl toward the inviscid value and reduces Cd toward
 * the minimum profile drag. The strength of the correction scales
 * with (c/r)^2, so it is strongest near the blade root and vanishes
 * toward the tip.
 *
 * The correction is bypassed when:
 * - c/r < 0.05  (rotational effect negligible)
 * - alpha < 0   (attached flow, no stall to delay)
 *
 * @param cl2d  Uncorrected (2D) lift coefficient.
 * @param cd2d  Uncorrected (2D) drag coefficient.
 * @param params  Local blade station geometry and flow conditions.
 * @returns Corrected Cl and Cd.
 */
export function applyStallDelay(
  cl2d: number,
  cd2d: number,
  params: StallDelayParams,
): { cl: number; cd: number } {
  const cr = params.chord / params.radius;

  // Skip correction where rotational effects are insignificant
  // or the flow is at negative incidence (no separation to delay).
  if (cr < CR_THRESHOLD || params.alpha < 0) {
    return { cl: cl2d, cd: cd2d };
  }

  // --- Correction factors (Du-Selig simplified) ---
  const crSq = cr * cr;
  const fl = Math.min(0.5 * crSq, FL_MAX);
  const fd = Math.min(0.25 * crSq, FD_MAX);

  // --- Lift correction ---
  // Blend 2D Cl toward the inviscid (potential-flow) Cl.
  const clPotential = clInviscid(params.alpha);
  const clCorrected = cl2d + fl * (clPotential - cl2d);

  // --- Drag correction ---
  // Blend 2D Cd toward the minimum profile drag.
  const cdMin = estimateCdMin(params.re);
  const cdCorrected = cd2d - fd * (cd2d - cdMin);

  return {
    cl: clCorrected,
    cd: Math.max(cdCorrected, cdMin), // never reduce below physical minimum
  };
}
