/**
 * Axial fan performance & noise model.
 *
 * Uses Blade Element Momentum (BEM) for aerodynamics
 * and BPM/Amiet/Gutin models for acoustics.
 *
 * Validated against published data:
 *   Noctua NF-A12x25, NF-A20, NF-A14
 *   Delta AFB1212VHE, AFB1212SHE
 *   ebm-papst 4184NXH
 */

import { BladeParams, PerformanceMetrics, RoomConfig, FilterConfig, StatorParams } from '../types';
import { requiredCFM, totalStaticPressure } from './airflow';
import { solveOperatingPointBEM, BEMResult } from './bem';
import { computeNoiseSpectrum, NoiseSpectrum } from './acoustics';
import { DuctConfig, DuctCorrection, computeDuctCorrection } from './ductEffects';
import { solveMultiStageOperatingPoint, computeStatorRecovery, StatorResult } from './stator';

/**
 * Check if blades overlap. Returns ratio > 0 if overlapping.
 */
export function bladeOverlapRatio(blades: BladeParams): number {
  const diamM = blades.diameter / 1000;
  const radiusM = diamM / 2;
  const hubRadiusM = radiusM * blades.hubRatio;
  const chordM = blades.chord / 1000;

  const checkRadius = hubRadiusM + 0.25 * (radiusM - hubRadiusM);
  const arcPerBlade = (2 * Math.PI * checkRadius) / blades.bladeCount;

  const r = 0.25;
  const chordAtR = chordM * (1 - (blades.taper / 100) * r);
  const pitchRad = (blades.pitchAngle * Math.PI) / 180;
  const tangentialChord = chordAtR * Math.cos(pitchRad);

  if (arcPerBlade <= 0) return 1;
  return Math.max(0, tangentialChord / arcPerBlade - 1.5);
}

export function computePerformance(
  blades: BladeParams,
  room: RoomConfig,
  filter: FilterConfig,
  duct?: DuctConfig,
  stator?: StatorParams,
): PerformanceMetrics {
  const reqCFM = requiredCFM(room);
  const reqM3s = reqCFM / 2118.88;
  const systemPa = totalStaticPressure(filter);

  // When ducted, the duct amplifies fan pressure (diffuser recovery, bell inlet).
  // Solve BEM for the reduced pressure the rotor actually needs to produce,
  // so the duct-corrected result matches the system target — not overshoots it.
  let targetPa = systemPa;
  if (duct && duct.hasDuct) {
    const dc = computeDuctCorrection(duct, blades.diameter, blades.hubRatio);
    if (dc.pressureFactor > 1) {
      targetPa = systemPa / dc.pressureFactor;
    }
  }

  // Solve operating point — with or without stator
  let bem: BEMResult;
  let statorResult: StatorResult | undefined;

  if (stator?.enabled) {
    const result = solveMultiStageOperatingPoint(blades, stator, reqM3s, Math.max(targetPa, 1));
    bem = result.bem;
    statorResult = result.statorResult;
  } else {
    bem = solveOperatingPointBEM(blades, reqM3s, Math.max(targetPa, 1));
  }

  const diamM = blades.diameter / 1000;
  const radiusM = diamM / 2;
  const tipSpeedMs = (bem.rpm * 2 * Math.PI / 60) * radiusM;
  const deliveredCFM = bem.volumeFlow * 2118.88;

  // Combined pressure (rotor + stator)
  const statorPressure = statorResult?.pressureRecoveryPa ?? 0;
  const totalPressure = bem.staticPressure + statorPressure;

  // Compute noise spectrum (with stator noise sources if present)
  const spectrum = computeNoiseSpectrum(bem, blades, 0.03, stator, statorResult);
  const noisedB = Math.round(Math.max(10, spectrum.oaspl_A) * 10) / 10;

  // Power
  const power = Math.max(0, bem.power);

  // Feasibility
  const overlap = bladeOverlapRatio(blades);
  const bladesOverlapFlag = overlap > 0;

  // Check if majority of stations are stalled
  const stalledCount = bem.stations.filter(s => s.stalled).length;
  const bladesStalled = stalledCount > bem.stations.length * 0.5;

  // Stator contribution data
  let statorContribution: PerformanceMetrics['statorContribution'];
  if (stator?.enabled && statorResult) {
    // Compute single-stage RPM for comparison
    const singleStageBem = solveOperatingPointBEM(blades, reqM3s, Math.max(targetPa, 1));
    const rpmReduction = singleStageBem.rpm > 0
      ? ((singleStageBem.rpm - bem.rpm) / singleStageBem.rpm) * 100
      : 0;
    statorContribution = {
      pressureRecoveryPa: Math.round(statorPressure * 10) / 10,
      rotorPressurePa: Math.round(bem.staticPressure * 10) / 10,
      rpmReduction: Math.round(rpmReduction * 10) / 10,
    };
  }

  // Apply duct corrections if present
  let ductCorrected: PerformanceMetrics['ductCorrected'];
  if (duct && duct.hasDuct) {
    const dc = computeDuctCorrection(duct, blades.diameter, blades.hubRatio);
    const corrPressure = Math.round(totalPressure * dc.pressureFactor * 10) / 10;
    const corrNoise = Math.round(Math.max(10, noisedB + dc.noiseReduction) * 10) / 10;
    ductCorrected = {
      deliveredCFM: Math.round(deliveredCFM * dc.thrustFactor),
      staticPressurePa: corrPressure,
      noisedB: corrNoise,
      power: Math.round(power * dc.thrustFactor * 10) / 10,
    };
  }

  // Use duct-corrected values for requirement check when ducted
  const effectiveCFM = ductCorrected?.deliveredCFM ?? deliveredCFM;
  const effectivePressure = ductCorrected?.staticPressurePa ?? totalPressure;

  const meetsRequirement =
    effectiveCFM >= reqCFM * 0.95 &&
    effectivePressure >= targetPa * 0.9 &&
    !bladesOverlapFlag &&
    !bladesStalled;

  return {
    requiredCFM: reqCFM,
    deliveredCFM,
    rpm: Math.max(0, Math.round(bem.rpm)),
    noisedB,
    staticPressurePa: Math.round(totalPressure * 10) / 10,
    tipSpeedMs: Math.round(tipSpeedMs * 10) / 10,
    meetsRequirement,
    bladesOverlap: bladesOverlapFlag,
    bladesStalled,
    power: Math.round(power * 10) / 10,
    ductCorrected,
    statorContribution,
  };
}

/**
 * Evaluate noise with a cached BEM result, varying only stator params.
 * Avoids re-running the BEM solver when only stator configuration changes.
 */
export function evaluateWithCachedBEM(
  bem: BEMResult,
  blades: BladeParams,
  stator: StatorParams,
  targetPa: number,
  duct?: DuctConfig,
): { noisedB: number; totalPressurePa: number } {
  const statorResult = computeStatorRecovery(bem, stator, blades);
  const totalPressure = bem.staticPressure + statorResult.pressureRecoveryPa;

  const spectrum = computeNoiseSpectrum(bem, blades, 0.03, stator, statorResult);
  let noisedB = Math.round(Math.max(10, spectrum.oaspl_A) * 10) / 10;

  if (duct && duct.hasDuct) {
    const dc = computeDuctCorrection(duct, blades.diameter, blades.hubRatio);
    noisedB = Math.round(Math.max(10, noisedB + dc.noiseReduction) * 10) / 10;
  }

  return { noisedB, totalPressurePa: totalPressure };
}
