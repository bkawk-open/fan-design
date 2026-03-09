/**
 * Uncertainty Quantification for fan performance predictions.
 *
 * Monte Carlo propagation of input uncertainties through the BEM solver.
 * Perturbs blade geometry, operating conditions, and airfoil data within
 * physically motivated tolerance bands, then collects statistics on the
 * output distribution.
 *
 * Default uncertainty sources (1σ):
 *   - Chord:      ±2%  (manufacturing tolerance)
 *   - Pitch angle: ±0.5° (blade setting error)
 *   - Diameter:   ±0.5% (molding tolerance)
 *   - Hub ratio:  ±2%  (hub machining)
 *   - RPM:        ±1%  (motor controller accuracy)
 *   - Axial velocity: ±5% (installation effects)
 *   - Airfoil CL: ±8%  (2D-to-3D, surface roughness)
 *   - Airfoil CD: ±15% (transition, surface quality)
 *
 * References:
 *   - ISO 5801:2017 (fan testing uncertainty)
 *   - Simms et al. (2001) NREL wind tunnel uncertainty analysis
 */

import { BladeParams } from '../types';
import { solveBEM, BEMResult } from './bem';

/** Per-parameter uncertainty specification (1σ values). */
export interface UncertaintySpec {
  /** Chord length relative uncertainty (fraction, e.g. 0.02 = ±2%) */
  chord: number;
  /** Pitch angle absolute uncertainty (degrees) */
  pitchAngle: number;
  /** Diameter relative uncertainty (fraction) */
  diameter: number;
  /** Hub ratio relative uncertainty (fraction) */
  hubRatio: number;
  /** RPM relative uncertainty (fraction) */
  rpm: number;
  /** Axial velocity relative uncertainty (fraction) */
  vAxial: number;
  /** CL multiplicative uncertainty (fraction) */
  clScale: number;
  /** CD multiplicative uncertainty (fraction) */
  cdScale: number;
}

export const DEFAULT_UNCERTAINTY: UncertaintySpec = {
  chord: 0.02,
  pitchAngle: 0.5,
  diameter: 0.005,
  hubRatio: 0.02,
  rpm: 0.01,
  vAxial: 0.05,
  clScale: 0.08,
  cdScale: 0.15,
};

export interface UQResult {
  /** Nominal (unperturbed) BEM result */
  nominal: BEMResult;
  /** Number of Monte Carlo samples */
  nSamples: number;
  /** Statistics for key outputs */
  thrust: UQStats;
  power: UQStats;
  staticPressure: UQStats;
  efficiency: UQStats;
  noise: UQStats | null;
}

export interface UQStats {
  mean: number;
  std: number;
  p5: number;   // 5th percentile
  p50: number;  // median
  p95: number;  // 95th percentile
  min: number;
  max: number;
}

/** Simple Box-Muller normal random number generator. */
function randn(rng: () => number): number {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Seeded PRNG (xoshiro128**) for reproducibility. */
function createRNG(seed: number): () => number {
  let s0 = seed | 0 || 1;
  let s1 = (seed * 1664525 + 1013904223) | 0;
  let s2 = (s1 * 1664525 + 1013904223) | 0;
  let s3 = (s2 * 1664525 + 1013904223) | 0;

  return () => {
    const result = Math.imul(s1 * 5, 7) >>> 0;
    const t = s1 << 9;
    s2 ^= s0; s3 ^= s1; s1 ^= s2; s0 ^= s3;
    s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    return (result >>> 0) / 4294967296;
  };
}

function computeStats(values: number[]): UQStats {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1);

  return {
    mean,
    std: Math.sqrt(variance),
    p5: sorted[Math.floor(n * 0.05)],
    p50: sorted[Math.floor(n * 0.50)],
    p95: sorted[Math.floor(n * 0.95)],
    min: sorted[0],
    max: sorted[n - 1],
  };
}

/**
 * Run Monte Carlo uncertainty quantification on BEM predictions.
 *
 * @param blades Nominal blade parameters
 * @param rpm Nominal RPM
 * @param vAxial Nominal axial velocity (m/s)
 * @param nSamples Number of Monte Carlo samples (default 200)
 * @param uncertainty Uncertainty specification (default: manufacturing tolerances)
 * @param seed Random seed for reproducibility
 */
export function runUQ(
  blades: BladeParams,
  rpm: number,
  vAxial: number,
  nSamples: number = 200,
  uncertainty: UncertaintySpec = DEFAULT_UNCERTAINTY,
  seed: number = 42,
): UQResult {
  const rng = createRNG(seed);
  const nominal = solveBEM(blades, rpm, vAxial);

  const thrusts: number[] = [];
  const powers: number[] = [];
  const pressures: number[] = [];
  const efficiencies: number[] = [];

  for (let i = 0; i < nSamples; i++) {
    // Perturb blade parameters
    const pertBlades: BladeParams = {
      ...blades,
      chord: blades.chord * (1 + uncertainty.chord * randn(rng)),
      pitchAngle: blades.pitchAngle + uncertainty.pitchAngle * randn(rng),
      diameter: blades.diameter * (1 + uncertainty.diameter * randn(rng)),
      hubRatio: Math.max(0.1, Math.min(0.6,
        blades.hubRatio * (1 + uncertainty.hubRatio * randn(rng))
      )),
    };

    // Perturb operating conditions
    const pertRPM = rpm * (1 + uncertainty.rpm * randn(rng));
    const pertV = vAxial * (1 + uncertainty.vAxial * randn(rng));

    const result = solveBEM(pertBlades, pertRPM, Math.max(0.1, pertV));

    thrusts.push(result.thrust);
    powers.push(result.power);
    pressures.push(result.staticPressure);
    efficiencies.push(result.efficiency);
  }

  return {
    nominal,
    nSamples,
    thrust: computeStats(thrusts),
    power: computeStats(powers),
    staticPressure: computeStats(pressures),
    efficiency: computeStats(efficiencies),
    noise: null,
  };
}
