/**
 * Calibration module — fit BEM predictions to prototype measurements.
 *
 * Users measure thrust at 2+ RPM values on a physical prototype,
 * then the module fits a linear scale factor: T_actual = k × T_predicted.
 * The fitted k is applied as a post-processing correction to all BEM
 * outputs (thrust, torque, power, pressure).
 *
 * Typical k values:
 *   - k ≈ 1.0: BEM is already accurate (good geometry, Re > 50k)
 *   - k ≈ 0.7–0.9: BEM overestimates (surface roughness, low Re)
 *   - k ≈ 1.1–1.3: BEM underestimates (duct effects boosting thrust)
 */

import { BEMResult } from './bem';

export interface CalibrationPoint {
  rpm: number;
  measuredThrust: number;  // N
  predictedThrust: number; // N (from BEM at same RPM)
}

export interface CalibrationProfile {
  name: string;
  thrustScale: number;     // multiplicative factor on thrust/pressure
  powerScale: number;      // multiplicative factor on torque/power
  points: CalibrationPoint[];
  r2: number;              // coefficient of determination
}

/**
 * Fit a calibration profile from measured vs predicted data points.
 *
 * Uses least-squares fit through the origin: k = Σ(m·p) / Σ(p²)
 * where m = measured, p = predicted.
 *
 * Power scale is estimated as k^1.5 (thrust scales as v², power as v³,
 * so if thrust is off by k, power is off by k^1.5 approximately).
 */
export function fitCalibration(
  points: CalibrationPoint[],
  name: string = 'Prototype',
): CalibrationProfile {
  if (points.length < 2) {
    return {
      name,
      thrustScale: 1,
      powerScale: 1,
      points,
      r2: 0,
    };
  }

  // Least-squares fit: k = Σ(m_i × p_i) / Σ(p_i²)
  let sumMP = 0;
  let sumPP = 0;
  for (const pt of points) {
    sumMP += pt.measuredThrust * pt.predictedThrust;
    sumPP += pt.predictedThrust * pt.predictedThrust;
  }

  const k = sumPP > 0 ? sumMP / sumPP : 1;

  // R² (coefficient of determination)
  const meanM = points.reduce((s, p) => s + p.measuredThrust, 0) / points.length;
  let ssTot = 0;
  let ssRes = 0;
  for (const pt of points) {
    ssTot += (pt.measuredThrust - meanM) ** 2;
    ssRes += (pt.measuredThrust - k * pt.predictedThrust) ** 2;
  }
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;

  return {
    name,
    thrustScale: k,
    powerScale: Math.pow(Math.abs(k), 1.5) * Math.sign(k),
    points,
    r2,
  };
}

/**
 * Apply calibration to a BEM result.
 * Returns a new BEMResult with scaled thrust, torque, power, and pressure.
 */
export function applyCalibration(
  result: BEMResult,
  cal: CalibrationProfile,
): BEMResult {
  const kt = cal.thrustScale;
  const kp = cal.powerScale;

  return {
    ...result,
    thrust: result.thrust * kt,
    torque: result.torque * kp,
    power: result.power * kp,
    staticPressure: result.staticPressure * kt,
    // Efficiency recalculated from corrected values
    efficiency: result.power * kp > 0
      ? (result.staticPressure * kt * result.volumeFlow) / (result.power * kp)
      : 0,
    stations: result.stations.map(s => ({
      ...s,
      dT: s.dT * kt,
      dQ: s.dQ * kp,
    })),
  };
}
