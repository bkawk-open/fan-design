/**
 * Duct/shroud interaction model for axial fans.
 *
 * Empirical corrections for ducted fan performance including:
 *   - Tip clearance loss (Lakshminarayana 1970)
 *   - Inlet bell lip suction thrust (Küchemann & Weber 1953)
 *   - Diffuser pressure recovery (Borda-Carnot)
 *   - Shroud friction loss
 *
 * References:
 *   - Lakshminarayana, B. (1970). "Methods of predicting the tip
 *     clearance effects in axial flow turbomachinery." J. Basic Eng.
 *   - Carolus, T. (2003). "Ventilatoren." Ch. 8, Teubner.
 *   - Küchemann, D. & Weber, J. (1953). "Aerodynamics of Propulsion."
 */

export interface DuctConfig {
  /** Whether the fan is ducted */
  hasDuct: boolean;
  /** Radial tip clearance (mm) */
  tipClearanceMm: number;
  /** Inlet bell radius ratio (bell_radius / fan_diameter, 0 = sharp edge) */
  inletBellRatio: number;
  /** Diffuser area ratio (exit_area / fan_area, 1.0 = no diffuser) */
  diffuserRatio: number;
  /** Shroud length / fan diameter */
  shroudLengthRatio: number;
}

export const DEFAULT_DUCT: DuctConfig = {
  hasDuct: false,
  tipClearanceMm: 1.0,
  inletBellRatio: 0.08,
  diffuserRatio: 1.0,
  shroudLengthRatio: 0.3,
};

export interface DuctCorrection {
  /** Pressure correction factor (multiply BEM pressure by this) */
  pressureFactor: number;
  /** Thrust correction factor */
  thrustFactor: number;
  /** Additional noise reduction from duct (dB, negative = quieter) */
  noiseReduction: number;
  /** Breakdown of individual effects */
  effects: {
    tipClearanceLoss: number;     // fraction lost (0-1)
    inletBellGain: number;       // fraction gained (0-0.3)
    diffuserRecovery: number;    // static pressure recovery fraction
    shroudFriction: number;      // friction loss fraction
  };
}

/**
 * Tip clearance loss factor.
 *
 * Lakshminarayana (1970): pressure rise drops approximately linearly
 * with gap/span ratio. Empirical coefficient 2.5 is typical for
 * axial fans with unshrouded tips.
 *
 * η_clear = 1 - k × (gap / blade_span)
 * where k ≈ 2.0–3.0, we use 2.5.
 */
function tipClearanceLoss(gapMm: number, bladeSpanMm: number): number {
  if (bladeSpanMm <= 0) return 1;
  const gapRatio = gapMm / bladeSpanMm;
  return Math.max(0.5, 1 - 2.5 * gapRatio);
}

/**
 * Inlet bell lip suction gain.
 *
 * A well-rounded inlet lip accelerates flow smoothly, reducing
 * separation and adding "lip thrust" from low pressure on the
 * bell mouth exterior. The effect scales with the bell radius ratio.
 *
 * For r/D > 0.1: significant gain (up to ~15% pressure increase).
 * For r/D = 0 (sharp edge): ~10% pressure loss from inlet separation.
 */
function inletBellEffect(bellRatio: number): number {
  if (bellRatio <= 0) {
    // Sharp edge: inlet separation reduces effective area
    return -0.10;
  }
  // Smooth bell: gain saturates around r/D = 0.15
  const gain = 0.15 * Math.tanh(bellRatio / 0.06);
  return gain;
}

/**
 * Diffuser static pressure recovery.
 *
 * Ideal: Cp = 1 - (A_fan/A_exit)² (all dynamic pressure recovered)
 * Real: efficiency ~60-80% of ideal for well-designed conical diffusers.
 *
 * Returns the fraction of fan dynamic pressure recovered as static pressure.
 */
function diffuserRecovery(areaRatio: number): number {
  if (areaRatio <= 1.0) return 0;
  // Ideal recovery
  const cpIdeal = 1 - 1 / (areaRatio * areaRatio);
  // Diffuser efficiency (conical, included angle ~7°)
  const etaDiffuser = 0.7;
  return cpIdeal * etaDiffuser;
}

/**
 * Shroud wall friction loss.
 *
 * Simple flat-plate turbulent friction on the shroud interior surface.
 * Loss coefficient scales with L/D.
 */
function shroudFrictionLoss(lengthRatio: number, fanDiameterMm: number): number {
  if (lengthRatio <= 0) return 0;
  // Turbulent friction coefficient (Re ~ 10^5 typical)
  const cf = 0.005;
  // Hydraulic loss: ΔP_friction / q_fan ≈ 4 × cf × L/D
  const loss = 4 * cf * lengthRatio;
  return Math.min(loss, 0.1); // cap at 10%
}

/**
 * Compute duct correction factors to apply to BEM free-rotor predictions.
 *
 * @param duct Duct configuration
 * @param fanDiameterMm Fan diameter in mm
 * @param hubRatio Hub-to-tip radius ratio
 * @returns Correction factors to multiply onto BEM outputs
 */
export function computeDuctCorrection(
  duct: DuctConfig,
  fanDiameterMm: number,
  hubRatio: number,
): DuctCorrection {
  if (!duct.hasDuct) {
    return {
      pressureFactor: 1,
      thrustFactor: 1,
      noiseReduction: 0,
      effects: {
        tipClearanceLoss: 0,
        inletBellGain: 0,
        diffuserRecovery: 0,
        shroudFriction: 0,
      },
    };
  }

  const bladeSpanMm = (fanDiameterMm / 2) * (1 - hubRatio);

  // Individual effects
  const tipLoss = 1 - tipClearanceLoss(duct.tipClearanceMm, bladeSpanMm);
  const bellGain = inletBellEffect(duct.inletBellRatio);
  const diffRecovery = diffuserRecovery(duct.diffuserRatio);
  const frictionLoss = shroudFrictionLoss(duct.shroudLengthRatio, fanDiameterMm);

  // Combined pressure factor
  // Start with free-rotor prediction, then apply corrections
  const pressureFactor = (1 - tipLoss) * (1 + bellGain) * (1 + diffRecovery) * (1 - frictionLoss);

  // Thrust factor: similar to pressure but without diffuser (diffuser
  // recovers static pressure, doesn't change fan thrust)
  const thrustFactor = (1 - tipLoss) * (1 + bellGain) * (1 - frictionLoss);

  // Noise reduction from duct:
  // - Well-ducted fans reduce tip vortex noise (~3 dB)
  // - Bell inlet reduces inflow turbulence (~1-2 dB)
  // - But duct resonances can add noise at certain frequencies
  let noiseReduction = -2.0 * Math.min(duct.inletBellRatio / 0.1, 1);
  if (duct.tipClearanceMm < 1.0) {
    noiseReduction -= 1.5; // reduced tip vortex noise
  }

  return {
    pressureFactor: Math.max(0.3, pressureFactor),
    thrustFactor: Math.max(0.3, thrustFactor),
    noiseReduction,
    effects: {
      tipClearanceLoss: tipLoss,
      inletBellGain: bellGain,
      diffuserRecovery: diffRecovery,
      shroudFriction: frictionLoss,
    },
  };
}

/**
 * Simple duct optimizer — find shroud parameters that maximize
 * performance for given constraints.
 *
 * Uses bounded search on each parameter independently (coordinate descent).
 * Fast enough for interactive use (~10ms per optimization).
 *
 * @param fanDiameterMm Fan outer diameter
 * @param hubRatio Hub/tip ratio
 * @param maxOuterDiameterMm Maximum shroud outer diameter (manufacturing constraint)
 * @param objective 'pressure' | 'noise' | 'balanced'
 */
export function optimizeDuct(
  fanDiameterMm: number,
  hubRatio: number,
  maxOuterDiameterMm: number,
  objective: 'pressure' | 'noise' | 'balanced' = 'balanced',
): DuctConfig {
  const maxTipClearance = Math.max(0.2, (maxOuterDiameterMm - fanDiameterMm) / 2);

  // Bounds
  const tipClearanceBounds = [0.2, Math.min(maxTipClearance, 3.0)];
  const bellRatioBounds = [0, 0.20];
  const diffuserBounds = [1.0, 1.5];
  const shroudLengthBounds = [0.1, 1.0];

  function score(duct: DuctConfig): number {
    const c = computeDuctCorrection(duct, fanDiameterMm, hubRatio);
    switch (objective) {
      case 'pressure':
        return c.pressureFactor;
      case 'noise':
        return -c.noiseReduction; // maximize noise reduction (more negative = better)
      case 'balanced':
        return c.pressureFactor * 0.6 + (-c.noiseReduction / 5) * 0.4;
    }
  }

  // Start with reasonable defaults
  let best: DuctConfig = {
    hasDuct: true,
    tipClearanceMm: 0.5,
    inletBellRatio: 0.1,
    diffuserRatio: 1.2,
    shroudLengthRatio: 0.3,
  };
  let bestScore = score(best);

  // Coordinate descent: optimize each parameter independently
  const N = 20; // search points per parameter
  for (let pass = 0; pass < 3; pass++) {
    // Tip clearance (minimize)
    for (let i = 0; i <= N; i++) {
      const tc = tipClearanceBounds[0] + (tipClearanceBounds[1] - tipClearanceBounds[0]) * i / N;
      const candidate = { ...best, tipClearanceMm: tc };
      const s = score(candidate);
      if (s > bestScore) { bestScore = s; best = candidate; }
    }

    // Bell ratio
    for (let i = 0; i <= N; i++) {
      const br = bellRatioBounds[0] + (bellRatioBounds[1] - bellRatioBounds[0]) * i / N;
      const candidate = { ...best, inletBellRatio: br };
      const s = score(candidate);
      if (s > bestScore) { bestScore = s; best = candidate; }
    }

    // Diffuser ratio
    for (let i = 0; i <= N; i++) {
      const dr = diffuserBounds[0] + (diffuserBounds[1] - diffuserBounds[0]) * i / N;
      const candidate = { ...best, diffuserRatio: dr };
      const s = score(candidate);
      if (s > bestScore) { bestScore = s; best = candidate; }
    }

    // Shroud length
    for (let i = 0; i <= N; i++) {
      const sl = shroudLengthBounds[0] + (shroudLengthBounds[1] - shroudLengthBounds[0]) * i / N;
      const candidate = { ...best, shroudLengthRatio: sl };
      const s = score(candidate);
      if (s > bestScore) { bestScore = s; best = candidate; }
    }
  }

  return best;
}
