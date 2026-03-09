/**
 * Stator (guide vane) solver for multi-stage axial fans.
 *
 * A downstream stator removes exit swirl from the rotor wake,
 * recovering its kinetic energy as additional static pressure.
 * This allows the rotor to run at lower RPM for the same total
 * pressure rise, reducing noise.
 *
 * Physics: The stator sits just downstream of the rotor disc, in the
 * near-wake where swirl velocity ≈ aPrime × ω × r (disc value, NOT
 * the far-wake 2× value). The swirl dynamic pressure 0.5 × ρ × v_θ²
 * is partially recoverable.
 *
 * The stator can only recover energy from swirl the rotor creates.
 * Recovery is capped at 40% of rotor static pressure — a stator
 * cannot produce more pressure than the rotor itself. Real-world
 * stators in small fans typically recover 15–30% additional pressure.
 *
 * References:
 *   - Wallis, "Axial Flow Fans and Ducts" (1983), Ch. 8
 *   - Carolus, "Ventilatoren" (2003), Ch. 5
 *   - Tyler & Sofrin, "Axial Flow Compressor Noise Studies" (SAE 1962)
 */

import { BladeParams, StatorParams } from '../types';
import { BEMResult, BEMStation, solveBEM } from './bem';

const RHO = 1.225;

/** Maximum stator recovery as fraction of rotor static pressure */
const MAX_STATOR_FRACTION = 0.40;

export interface StatorStation {
  r: number;          // radial position (m)
  vTheta: number;     // swirl velocity (m/s)
  vAxial: number;     // axial velocity (m/s)
  vRel: number;       // velocity relative to stator vane (m/s)
  qSwirl: number;     // swirl dynamic pressure (Pa)
  re: number;         // Reynolds number on stator chord
  alpha: number;      // estimated angle of attack on stator (deg)
  chord: number;      // stator local chord (m)
}

export interface StatorResult {
  pressureRecoveryPa: number;
  stations: StatorStation[];
  totalSwirl: number;       // area-weighted mean swirl velocity (m/s)
}

/**
 * Compute stator swirl recovery from a BEM rotor solution.
 *
 * For each BEM station:
 *   - Extract swirl velocity from the near-wake (disc value)
 *   - Compute local swirl dynamic pressure
 *   - Area-weight and apply recovery efficiency
 *   - Cap at MAX_STATOR_FRACTION of rotor static pressure
 */
export function computeStatorRecovery(
  bem: BEMResult,
  stator: StatorParams,
  blades: BladeParams,
): StatorResult {
  const omega = (bem.rpm * 2 * Math.PI) / 60;
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const annulusArea = Math.PI * (tipR * tipR - hubR * hubR);
  const span = tipR - hubR;
  const numStations = bem.stations.length;

  if (numStations === 0 || omega < 0.1) {
    return { pressureRecoveryPa: 0, stations: [], totalSwirl: 0 };
  }

  const dr = span / numStations;
  const statorChordM = stator.chord / 1000;
  const NU = 1.5e-5;

  let swirlEnergySum = 0;
  let swirlVelSum = 0;
  let areaSum = 0;
  const stations: StatorStation[] = [];

  for (let i = 0; i < numStations; i++) {
    const st = bem.stations[i];
    const r = st.r;

    // Near-wake swirl velocity (disc value, stationary frame)
    // The stator is close to the rotor, so it sees the disc swirl,
    // not the far-wake value (which would be 2×).
    const vTheta = st.aPrime * omega * r;

    // Axial velocity through the rotor disc
    const vAxial = st.vRel * Math.sin(st.phi);

    // Velocity relative to the stator vane
    const vRelStator = Math.sqrt(vAxial * vAxial + vTheta * vTheta);

    // Swirl dynamic pressure
    const qSwirl = 0.5 * RHO * vTheta * vTheta;

    // Annular area of this strip
    const dA = 2 * Math.PI * r * dr;

    swirlEnergySum += qSwirl * dA;
    swirlVelSum += Math.abs(vTheta) * dA;
    areaSum += dA;

    // Stator vane local chord with taper
    const rNorm = (r - hubR) / span;
    const localChord = statorChordM * Math.max(1 - (stator.taper / 100) * rNorm, 0.1);

    // Reynolds number on stator vane
    const re = vRelStator * localChord / NU;

    // Estimated angle of attack: stator is set to remove swirl
    // Inflow angle to stator = atan(vTheta / vAxial)
    // If vane is perfectly aligned, alpha ≈ 0; with some residual, small alpha
    const inflowAngle = Math.atan2(Math.abs(vTheta), Math.max(vAxial, 0.1));
    const alphaDeg = inflowAngle * (180 / Math.PI) * 0.1; // residual ~10% of inflow angle

    stations.push({
      r,
      vTheta,
      vAxial,
      vRel: vRelStator,
      qSwirl,
      re,
      alpha: alphaDeg,
      chord: localChord,
    });
  }

  // Area-weighted pressure recovery with efficiency
  let pressureRecoveryPa = stator.efficiency * swirlEnergySum / Math.max(annulusArea, 1e-6);

  // Cap: stator cannot recover more than MAX_STATOR_FRACTION of rotor pressure.
  // A stator only removes swirl the rotor creates — it cannot create net work.
  const maxRecovery = Math.abs(bem.staticPressure) * MAX_STATOR_FRACTION;
  pressureRecoveryPa = Math.min(pressureRecoveryPa, maxRecovery);

  const totalSwirl = areaSum > 0 ? swirlVelSum / areaSum : 0;

  return { pressureRecoveryPa, stations, totalSwirl };
}

/**
 * Solve multi-stage (rotor + stator) operating point.
 *
 * Same RPM bisection as solveOperatingPointBEM, but the target for the
 * rotor is reduced by the stator's pressure recovery. This converges
 * at a lower RPM.
 */
export function solveMultiStageOperatingPoint(
  blades: BladeParams,
  stator: StatorParams,
  targetFlow: number,
  targetPa: number,
): { bem: BEMResult; statorResult: StatorResult } {
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const annulusArea = Math.PI * (tipR * tipR - hubR * hubR);
  const vAxial = targetFlow / annulusArea;

  // Initial RPM estimate
  const uTipEst = Math.sqrt(targetPa / (0.5 * RHO * 0.15));
  const rpmEst = (uTipEst * 60) / (2 * Math.PI * tipR);

  let rpmLo = Math.max(30, rpmEst * 0.15);
  let rpmHi = Math.max(200, rpmEst * 5);

  // Ensure high end produces enough pressure
  let resultHi = solveBEM(blades, rpmHi, vAxial);
  let statorHi = computeStatorRecovery(resultHi, stator, blades);
  for (let i = 0; i < 8 && (resultHi.staticPressure + statorHi.pressureRecoveryPa) < targetPa * 1.1; i++) {
    rpmHi *= 2;
    resultHi = solveBEM(blades, rpmHi, vAxial);
    statorHi = computeStatorRecovery(resultHi, stator, blades);
  }

  let bestBem = resultHi;
  let bestStator = statorHi;

  // Bisection on RPM, comparing rotor + stator pressure to target
  for (let iter = 0; iter < 30; iter++) {
    const rpmMid = (rpmLo + rpmHi) / 2;
    const bem = solveBEM(blades, rpmMid, vAxial);
    const sr = computeStatorRecovery(bem, stator, blades);
    const totalPressure = bem.staticPressure + sr.pressureRecoveryPa;

    const err = Math.abs(totalPressure - targetPa) / Math.max(targetPa, 0.1);
    if (err < 0.005) {
      bestBem = bem;
      bestStator = sr;
      break;
    }

    if (totalPressure < targetPa) {
      rpmLo = rpmMid;
    } else {
      rpmHi = rpmMid;
      bestBem = bem;
      bestStator = sr;
    }
  }

  return { bem: bestBem, statorResult: bestStator };
}

/**
 * Check if a stator blade count is compatible with the rotor blade count.
 *
 * Returns false if one count is a multiple of the other or if
 * gcd > 2, which would create strong rotor-stator interaction tones.
 */
export function isValidStatorCount(rotorBlades: number, statorBlades: number): boolean {
  if (rotorBlades <= 0 || statorBlades <= 0) return false;

  // Reject if one is a multiple of the other
  if (statorBlades % rotorBlades === 0 || rotorBlades % statorBlades === 0) {
    return false;
  }

  // Reject if gcd > 2 (strong interaction modes)
  const g = gcd(rotorBlades, statorBlades);
  if (g > 2) return false;

  return true;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}
