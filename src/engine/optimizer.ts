import { BladeParams, RoomConfig, FilterConfig, InlineConfig, StatorParams, DEFAULT_STATOR } from '../types';
import { computePerformance, evaluateWithCachedBEM } from './aerodynamics';
import { DuctConfig, optimizeDuct } from './ductEffects';
import { isValidStatorCount, computeStatorRecovery, solveMultiStageOperatingPoint } from './stator';
import { solveOperatingPointBEM } from './bem';
import { requiredCFM, totalStaticPressure } from './airflow';

interface SliderRange {
  key: keyof BladeParams;
  min: number;
  max: number;
  step: number;
}

// Practical engineering limits for the optimizer.
// These are tighter than the UI slider ranges because the optimizer
// should only produce buildable, physically reasonable designs.
const RANGES: SliderRange[] = [
  { key: 'diameter', min: 100, max: 1000, step: 25 },
  { key: 'bladeCount', min: 3, max: 12, step: 1 },    // 2-blade has severe vibration issues
  { key: 'pitchAngle', min: 15, max: 45, step: 5 },    // <15° can't build pressure, >45° stalls
  { key: 'chord', min: 15, max: 120, step: 10 },        // <15mm not structurally viable
  { key: 'taper', min: 0, max: 70, step: 10 },          // >70% leaves razor-thin tips
  { key: 'sweep', min: 0, max: 60, step: 10 },          // >60% causes structural/aero issues
  { key: 'hubRatio', min: 0.2, max: 0.45, step: 0.05 }, // practical hub range
];

/**
 * Compute adaptive hub ratio search values based on fan diameter and required flow.
 * Large fans at low flow need higher hub ratios to maintain adequate annulus velocity
 * and avoid blade stall (axial velocity too low → steep flow angles → high alpha).
 */
function adaptiveHubRatios(fanDiameterMm: number, requiredM3s: number): number[] {
  const tipR = fanDiameterMm / 2000; // metres
  // Target minimum annulus axial velocity of ~2 m/s to avoid widespread stall
  const minVaxial = 2.0;
  // Annulus area = π(R² - r²), velocity = Q/A
  // Solve for hub ratio where velocity = minVaxial:
  // Q / (π(R² - (hR)²)) = minVaxial → hR² = R² - Q/(π·minVaxial) → h = sqrt(1 - Q/(π·R²·minVaxial))
  const areaNeeded = requiredM3s / minVaxial;
  const maxArea = Math.PI * tipR * tipR;
  const ratioSq = 1 - areaNeeded / maxArea;
  // Minimum hub ratio: ensure annulus isn't too large for the flow
  const minHub = ratioSq > 0.04 ? Math.sqrt(ratioSq) * 0.8 : 0.20; // 80% of stall-avoidance limit
  const maxHub = Math.min(0.75, Math.max(0.50, minHub + 0.25));

  const ratios: number[] = [];
  const step = 0.05;
  const start = Math.max(0.20, Math.round(minHub / step) * step);
  for (let h = start; h <= maxHub + 0.001; h += step) {
    ratios.push(Math.round(h * 1000) / 1000);
  }
  // Ensure we have at least a few values
  if (ratios.length < 3) {
    return [0.30, 0.35, 0.40, 0.45, 0.50];
  }
  return ratios;
}

function rangeValues(r: SliderRange): number[] {
  const vals: number[] = [];
  for (let v = r.min; v <= r.max; v += r.step) {
    vals.push(Math.round(v * 100) / 100);
  }
  return vals;
}

/**
 * Manufacturing constraint check.
 * Rejects designs that cannot be 3D printed (FDM) or injection molded.
 */
function isManufacturable(blades: BladeParams, stator?: StatorParams): boolean {
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const hubDiameterMm = blades.diameter * blades.hubRatio;

  // Hub must fit a 2204-size BLDC motor (≥22mm)
  if (hubDiameterMm < 22) return false;

  // Tip chord at rNorm=0.95 must be ≥2.0mm (FDM minimum)
  const exp = blades.tipTaperExp ?? 1.0;
  const tipChordMm = blades.chord * Math.max(1 - (blades.taper / 100) * Math.pow(0.95, exp), 0.1);
  if (tipChordMm < 2.0) return false;

  // Tip thickness (chord × 0.12 for NACA 4412) ≥ 0.5mm
  const tipThicknessMm = tipChordMm * 0.12;
  if (tipThicknessMm < 0.5) return false;

  // Stator constraints
  if (stator?.enabled) {
    const statorTipChordMm = stator.chord * Math.max(1 - (stator.taper / 100) * 0.95, 0.1);
    if (statorTipChordMm < 3.0) return false;
  }

  return true;
}

/**
 * Maximum chord for an inline fan based on solidity constraint.
 *
 * Solidity σ = B·c / (2π·r) should stay below ~0.8 at 75% span
 * to avoid excessive cascade interference and flow blockage.
 * Also capped at 80% of blade span for geometric feasibility.
 */
function maxInlineChord(fanDiameterMm: number, bladeCount: number, hubRatio: number): number {
  const tipR = fanDiameterMm / 2;
  const hubR = tipR * hubRatio;
  const span = tipR - hubR;
  const r75 = hubR + 0.75 * span;

  // σ < 0.8 at 75% span → c < 0.8 × 2π × r75 / B
  const solidityLimit = (0.8 * 2 * Math.PI * r75) / bladeCount;

  // Also cap at 80% of span
  const spanLimit = span * 0.8;

  return Math.round(Math.min(solidityLimit, spanLimit));
}

/**
 * Multi-pass optimizer: coarse grid search then local refinement.
 * Finds blade params that minimize noise while meeting airflow requirements.
 */
export function optimizeForNoise(
  room: RoomConfig,
  filter: FilterConfig,
  onProgress?: (best: BladeParams, noise: number, phase: string) => void,
): BladeParams {
  let bestParams: BladeParams = {
    diameter: 300, bladeCount: 7, pitchAngle: 25, chord: 35,
    taper: 40, sweep: 30, serrations: true, hubRatio: 0.3,
  };
  let bestNoise = Infinity;

  // --- Phase 1: Coarse grid search ---
  const diameters = rangeValues(RANGES[0]);
  const bladeCounts = rangeValues(RANGES[1]);
  const pitches = rangeValues(RANGES[2]);
  const chords = rangeValues(RANGES[3]);

  for (const diameter of diameters) {
    for (const bladeCount of bladeCounts) {
      for (const pitchAngle of pitches) {
        for (const chord of chords) {
          const candidate: BladeParams = {
            diameter, bladeCount, pitchAngle, chord,
            taper: 50, sweep: 45, serrations: true, hubRatio: 0.3,
          };
          if (!isManufacturable(candidate)) continue;
          const m = computePerformance(candidate, room, filter);
          if (m.meetsRequirement && m.noisedB < bestNoise) {
            bestNoise = m.noisedB;
            bestParams = { ...candidate };
          }
        }
      }
    }
  }

  if (onProgress) onProgress(bestParams, bestNoise, 'Coarse search complete');

  // --- Phase 2: Fine-tune around the best coarse result ---
  for (let pass = 0; pass < 3; pass++) {
    for (const range of RANGES) {
      const current = bestParams[range.key] as number;
      const fineStep = range.key === 'hubRatio' ? 0.025 : Math.max(range.step / 2, 1);
      const lo = Math.max(range.min, current - range.step * 3);
      const hi = Math.min(range.max, current + range.step * 3);

      for (let v = lo; v <= hi; v += fineStep) {
        const rounded = Math.round(v * 100) / 100;
        const candidate = { ...bestParams, [range.key]: rounded };
        if (!isManufacturable(candidate)) continue;
        const m = computePerformance(candidate, room, filter);
        if (m.meetsRequirement && m.noisedB < bestNoise) {
          bestNoise = m.noisedB;
          bestParams = { ...candidate };
        }
      }
    }
    if (onProgress) onProgress(bestParams, bestNoise, `Refinement pass ${pass + 1}/3`);
  }

  bestParams.serrations = true;
  return bestParams;
}

/**
 * Inline fan optimizer.
 *
 * Key differences from free-air optimizer:
 * - Fan diameter is fixed to fit inside the duct (ductDiam − 2×wall − 2×clearance)
 * - Always ducted with tight tip clearance
 * - Higher hub ratio (motor in airstream, typically 0.35–0.50)
 * - Optimizes for noise while meeting static pressure requirement
 * - Returns both optimized blade params and matching duct config
 */
export function optimizeInline(
  room: RoomConfig,
  filter: FilterConfig,
  inline: InlineConfig,
  onProgress?: (best: BladeParams, noise: number, phase: string) => void,
): { blades: BladeParams; duct: DuctConfig } {
  // Fan diameter: duct ID minus wall clearance (2mm each side for mounting)
  const wallClearance = 4; // mm total
  const fanDiameter = inline.ductDiameterMm - wallClearance;

  // Optimize duct for noise (diffuser recovers dynamic pressure → lower RPM)
  const ductConfig = optimizeDuct(fanDiameter, 0.40, inline.ductDiameterMm, 'noise');

  let bestParams: BladeParams = {
    diameter: fanDiameter, bladeCount: 7, pitchAngle: 30, chord: 25,
    taper: 30, sweep: 30, serrations: true, hubRatio: 0.40,
  };
  let bestNoise = Infinity;

  // --- Phase 1a: Core geometry search ---
  const bladeCounts = [5, 6, 7, 8, 9, 10, 11, 12];
  // Larger fans at low flow need lower pitch to avoid stall
  const pitches = fanDiameter >= 150 ? [10, 12, 15, 18, 20, 25, 30, 35, 40, 45] : [20, 25, 30, 35, 40, 45];
  const reqM3sForHub = requiredCFM(room) / 2118.88;
  const hubRatios = adaptiveHubRatios(fanDiameter, reqM3sForHub);

  for (const bladeCount of bladeCounts) {
    for (const pitchAngle of pitches) {
      for (const hubRatio of hubRatios) {
        const mc = maxInlineChord(fanDiameter, bladeCount, hubRatio);
        const chordVals = [];
        for (let c = 10; c <= mc; c += 5) chordVals.push(c);
        if (chordVals.length === 0) chordVals.push(10);

        for (const chord of chordVals) {
          const candidate: BladeParams = {
            diameter: fanDiameter, bladeCount, pitchAngle, chord,
            taper: 40, sweep: 30, serrations: true, hubRatio,
          };
          if (!isManufacturable(candidate)) continue;
          const m = computePerformance(candidate, room, filter, ductConfig);
          if (m.meetsRequirement && m.noisedB < bestNoise) {
            bestNoise = m.noisedB;
            bestParams = { ...candidate };
          }
        }
      }
    }
  }

  if (onProgress) onProgress(bestParams, bestNoise, 'Phase 1a complete');

  // --- Phase 1b: Noise parameter search around winner ---
  for (const taper of [20, 40, 60]) {
    for (const sweep of [15, 30, 45, 60]) {
      for (const twistBias of [0, 0.25, 0.5, 0.75, 1.0]) {
        for (const tipTaperExp of [1.0, 1.5, 2.0, 2.5]) {
          const candidate: BladeParams = {
            ...bestParams, taper, sweep, twistBias, tipTaperExp,
            diameter: fanDiameter,
          };
          if (!isManufacturable(candidate)) continue;
          const m = computePerformance(candidate, room, filter, ductConfig);
          if (m.meetsRequirement && m.noisedB < bestNoise) {
            bestNoise = m.noisedB;
            bestParams = { ...candidate };
          }
        }
      }
    }
  }

  if (onProgress) onProgress(bestParams, bestNoise, 'Phase 1b complete');

  // --- Phase 2: Fine-tune ---
  const inlineRanges: SliderRange[] = [
    { key: 'bladeCount', min: 5, max: 12, step: 1 },
    { key: 'pitchAngle', min: fanDiameter >= 150 ? 10 : 20, max: 45, step: 5 },
    { key: 'chord', min: 10, max: maxInlineChord(fanDiameter, bestParams.bladeCount, bestParams.hubRatio), step: 5 },
    { key: 'taper', min: 10, max: 60, step: 10 },
    { key: 'sweep', min: 0, max: 60, step: 10 },
    { key: 'hubRatio', min: hubRatios[0], max: hubRatios[hubRatios.length - 1], step: 0.025 },
  ];

  for (let pass = 0; pass < 3; pass++) {
    for (const range of inlineRanges) {
      const current = bestParams[range.key] as number;
      const fineStep = range.key === 'hubRatio' ? 0.0125 : Math.max(range.step / 2, 1);
      const maxVal = range.key === 'chord'
        ? maxInlineChord(fanDiameter, bestParams.bladeCount, bestParams.hubRatio)
        : range.max;
      const lo = Math.max(range.min, current - range.step * 2);
      const hi = Math.min(maxVal, current + range.step * 2);

      for (let v = lo; v <= hi; v += fineStep) {
        const rounded = Math.round(v * 1000) / 1000;
        const candidate = { ...bestParams, [range.key]: rounded, diameter: fanDiameter };
        if (!isManufacturable(candidate)) continue;
        const m = computePerformance(candidate, room, filter, ductConfig);
        if (m.meetsRequirement && m.noisedB < bestNoise) {
          bestNoise = m.noisedB;
          bestParams = { ...candidate };
        }
      }
    }

    // Fine-tune twist bias (step 0.1)
    const currentTB = bestParams.twistBias ?? 0;
    for (let tb = Math.max(-0.5, currentTB - 0.3); tb <= Math.min(1.0, currentTB + 0.3); tb += 0.1) {
      const rounded = Math.round(tb * 10) / 10;
      const candidate = { ...bestParams, twistBias: rounded, diameter: fanDiameter };
      if (!isManufacturable(candidate)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune tip taper exponent (step 0.25)
    const currentTE = bestParams.tipTaperExp ?? 1.0;
    for (let te = Math.max(1.0, currentTE - 0.5); te <= Math.min(3.0, currentTE + 0.5); te += 0.25) {
      const rounded = Math.round(te * 100) / 100;
      const candidate = { ...bestParams, tipTaperExp: rounded, diameter: fanDiameter };
      if (!isManufacturable(candidate)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    if (onProgress) onProgress(bestParams, bestNoise, `Refinement pass ${pass + 1}/3`);
  }

  bestParams.serrations = true;
  bestParams.diameter = fanDiameter; // enforce

  return { blades: bestParams, duct: ductConfig };
}

/**
 * Inline fan optimizer with stator (guide vane) support.
 *
 * The key insight: with a stator, higher-pitch rotors become viable
 * because the stator recovers the extra swirl energy. The optimizer
 * must explore this regime rather than just defaulting to low-pitch.
 *
 * Strategy:
 *   Phase 1: Grid search across blade count, pitch, chord, hub ratio
 *            WITH stator active (so higher-pitch designs get credit
 *            for stator recovery and lower RPM)
 *   Phase 2: Fix best rotor, search stator blade count, chord, gap
 *   Phase 3: Joint fine-tuning — alternate rotor and stator params
 *   Phase 4: Compare with no-stator optimum (stator only wins if
 *            it actually reduces noise vs rotor-only)
 */
export function optimizeInlineWithStator(
  room: RoomConfig,
  filter: FilterConfig,
  inline: InlineConfig,
  onProgress?: (best: BladeParams, noise: number, phase: string) => void,
): { blades: BladeParams; duct: DuctConfig; stator: StatorParams } {
  const wallClearance = 4;
  const fanDiameter = inline.ductDiameterMm - wallClearance;

  // Optimize duct for noise (diffuser recovers dynamic pressure → lower RPM)
  const ductConfig = optimizeDuct(fanDiameter, 0.40, inline.ductDiameterMm, 'noise');

  let bestStator: StatorParams = { ...DEFAULT_STATOR, enabled: true };
  let bestParams: BladeParams = {
    diameter: fanDiameter, bladeCount: 7, pitchAngle: 30, chord: 25,
    taper: 30, sweep: 30, serrations: true, hubRatio: 0.40,
  };
  let bestNoise = Infinity;

  // --- Phase 1a: Core geometry search with stator active ---
  // Find best bladeCount/pitch/hubRatio/chord with moderate defaults
  const bladeCounts = [5, 6, 7, 8, 9, 10, 11];
  // Larger fans at low flow need lower pitch to avoid stall
  const pitches = fanDiameter >= 150 ? [10, 12, 15, 18, 20, 25, 30, 35, 40, 45] : [25, 30, 35, 40, 45];
  const reqM3sForHub = requiredCFM(room) / 2118.88;
  const hubRatios = adaptiveHubRatios(fanDiameter, reqM3sForHub);

  for (const bladeCount of bladeCounts) {
    const sBC = isValidStatorCount(bladeCount, 9) ? 9
      : isValidStatorCount(bladeCount, 11) ? 11
      : isValidStatorCount(bladeCount, 13) ? 13 : 9;
    const statorForSearch: StatorParams = { ...DEFAULT_STATOR, enabled: true, bladeCount: sBC };

    for (const pitchAngle of pitches) {
      for (const hubRatio of hubRatios) {
        const mc = maxInlineChord(fanDiameter, bladeCount, hubRatio);
        const chordVals = [];
        for (let c = 10; c <= mc; c += 5) chordVals.push(c);
        if (chordVals.length === 0) chordVals.push(10);

        for (const chord of chordVals) {
          const candidate: BladeParams = {
            diameter: fanDiameter, bladeCount, pitchAngle, chord,
            taper: 40, sweep: 30, serrations: true, hubRatio,
          };
          if (!isManufacturable(candidate, statorForSearch)) continue;
          const m = computePerformance(candidate, room, filter, ductConfig, statorForSearch);
          if (m.meetsRequirement && m.noisedB < bestNoise) {
            bestNoise = m.noisedB;
            bestParams = { ...candidate };
            bestStator = { ...statorForSearch };
          }
        }
      }
    }
  }

  if (onProgress) onProgress(bestParams, bestNoise, 'Phase 1a: Core geometry complete');

  // --- Phase 1b: Noise parameter search around Phase 1a winner ---
  // Explore taper, sweep, twistBias, tipTaperExp combinations
  // ~3×4×5×4 = 240 candidates (fast)
  for (const taper of [20, 40, 60]) {
    for (const sweep of [15, 30, 45, 60]) {
      for (const twistBias of [0, 0.25, 0.5, 0.75, 1.0]) {
        for (const tipTaperExp of [1.0, 1.5, 2.0, 2.5]) {
          const candidate: BladeParams = {
            ...bestParams, taper, sweep, twistBias, tipTaperExp,
            diameter: fanDiameter,
          };
          if (!isManufacturable(candidate, bestStator)) continue;
          const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
          if (m.meetsRequirement && m.noisedB < bestNoise) {
            bestNoise = m.noisedB;
            bestParams = { ...candidate };
          }
        }
      }
    }
  }

  if (onProgress) onProgress(bestParams, bestNoise, 'Phase 1b: Noise params complete');

  // --- Phase 2: Two-pass stator screening ---
  // Expanded grid: more blade counts, chords, gaps, taper, sweep
  const statorBladeCounts = [7, 9, 11, 13, 15];
  const statorChords = [8, 12, 16, 20, 24, 28];
  const statorGaps = [5, 8, 11, 15, 20, 25];
  const statorEfficiencies = [0.65, 0.75, 0.85];
  const statorTapers = [0, 15, 30];
  const statorSweeps = [0, 10, 20];

  // Solve multi-stage BEM for cached noise screening
  const reqCFMVal = requiredCFM(room);
  const reqM3s = reqCFMVal / 2118.88;
  const targetPa = totalStaticPressure(filter);

  const multiStageRef = solveMultiStageOperatingPoint(bestParams, bestStator, reqM3s, Math.max(targetPa, 1));
  const cachedBem = multiStageRef.bem;

  // Pass A: Screen ALL candidates using cached BEM + noise evaluation (~0.5ms each)
  // Recovery doesn't depend on stator chord/gap/bladeCount (only η), so we must
  // rank by estimated total noise to find the best stator configuration.
  interface StatorCandidate {
    stator: StatorParams;
    noisedB: number;
  }
  const passACandidates: StatorCandidate[] = [];

  for (const sBlades of statorBladeCounts) {
    if (!isValidStatorCount(bestParams.bladeCount, sBlades)) continue;
    for (const sChord of statorChords) {
      for (const sGap of statorGaps) {
        for (const sEff of statorEfficiencies) {
          for (const sTaper of statorTapers) {
            for (const sSweep of statorSweeps) {
              const statorCandidate: StatorParams = {
                enabled: true,
                bladeCount: sBlades,
                chord: sChord,
                axialGap: sGap,
                efficiency: sEff,
                taper: sTaper,
                sweep: sSweep,
              };
              if (!isManufacturable(bestParams, statorCandidate)) continue;
              // Evaluate noise using cached BEM (fast: no BEM re-solve)
              const result = evaluateWithCachedBEM(cachedBem, bestParams, statorCandidate, targetPa, ductConfig);
              passACandidates.push({ stator: statorCandidate, noisedB: result.noisedB });
            }
          }
        }
      }
    }
  }

  // Keep top 20 by estimated noise, verify with full computePerformance
  passACandidates.sort((a, b) => a.noisedB - b.noisedB);
  const top20 = passACandidates.slice(0, 20);

  for (const { stator: statorCandidate } of top20) {
    const m = computePerformance(bestParams, room, filter, ductConfig, statorCandidate);
    if (m.meetsRequirement && m.noisedB < bestNoise) {
      bestNoise = m.noisedB;
      bestStator = { ...statorCandidate };
    }
  }

  if (onProgress) onProgress(bestParams, bestNoise, 'Phase 2: Stator search complete');

  // --- Phase 3: Joint fine-tuning ---
  for (let pass = 0; pass < 3; pass++) {
    // Fine-tune rotor pitch (2° steps)
    const currentPitch = bestParams.pitchAngle;
    const minPitch = fanDiameter >= 150 ? 8 : 20;
    for (let p = Math.max(minPitch, currentPitch - 8); p <= Math.min(45, currentPitch + 8); p += 2) {
      const candidate = { ...bestParams, pitchAngle: p, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune rotor chord
    const mc = maxInlineChord(fanDiameter, bestParams.bladeCount, bestParams.hubRatio);
    const currentChord = bestParams.chord;
    for (let c = Math.max(10, currentChord - 10); c <= Math.min(mc, currentChord + 10); c += 2) {
      const candidate = { ...bestParams, chord: c, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune stator chord and gap
    const currentSChord = bestStator.chord;
    for (let c = Math.max(8, currentSChord - 6); c <= Math.min(35, currentSChord + 6); c += 2) {
      const statorCandidate = { ...bestStator, chord: c };
      if (!isManufacturable(bestParams, statorCandidate)) continue;
      const m = computePerformance(bestParams, room, filter, ductConfig, statorCandidate);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestStator = { ...statorCandidate };
      }
    }

    const currentGap = bestStator.axialGap;
    for (let g = Math.max(5, currentGap - 5); g <= Math.min(25, currentGap + 5); g += 2) {
      const statorCandidate = { ...bestStator, axialGap: g };
      const m = computePerformance(bestParams, room, filter, ductConfig, statorCandidate);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestStator = { ...statorCandidate };
      }
    }

    // Fine-tune stator sweep (reduces stator TE noise)
    const currentStatorSweep = bestStator.sweep;
    for (let ss = Math.max(0, currentStatorSweep - 10); ss <= Math.min(30, currentStatorSweep + 10); ss += 5) {
      const statorCandidate = { ...bestStator, sweep: ss };
      if (!isManufacturable(bestParams, statorCandidate)) continue;
      const m = computePerformance(bestParams, room, filter, ductConfig, statorCandidate);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestStator = { ...statorCandidate };
      }
    }

    // Fine-tune stator taper
    const currentStatorTaper = bestStator.taper;
    for (let st = Math.max(0, currentStatorTaper - 15); st <= Math.min(50, currentStatorTaper + 15); st += 5) {
      const statorCandidate = { ...bestStator, taper: st };
      if (!isManufacturable(bestParams, statorCandidate)) continue;
      const m = computePerformance(bestParams, room, filter, ductConfig, statorCandidate);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestStator = { ...statorCandidate };
      }
    }

    // Fine-tune taper (centered on current, step 5)
    const currentTaper = bestParams.taper;
    for (let t = Math.max(0, currentTaper - 20); t <= Math.min(70, currentTaper + 20); t += 5) {
      const candidate = { ...bestParams, taper: t, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune sweep (centered on current, step 5, up to 60)
    const currentSweep = bestParams.sweep;
    for (let s = Math.max(0, currentSweep - 15); s <= Math.min(60, currentSweep + 15); s += 5) {
      const candidate = { ...bestParams, sweep: s, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune hub ratio
    const currentHub = bestParams.hubRatio;
    const hubMin = hubRatios[0];
    const hubMax = hubRatios[hubRatios.length - 1];
    for (let h = Math.max(hubMin, currentHub - 0.05); h <= Math.min(hubMax, currentHub + 0.05); h += 0.0125) {
      const candidate = { ...bestParams, hubRatio: Math.round(h * 1000) / 1000, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune twist bias (step 0.1)
    const currentTB = bestParams.twistBias ?? 0;
    for (let tb = Math.max(-0.5, currentTB - 0.3); tb <= Math.min(1.0, currentTB + 0.3); tb += 0.1) {
      const rounded = Math.round(tb * 10) / 10;
      const candidate = { ...bestParams, twistBias: rounded, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune tip taper exponent (step 0.25)
    const currentTE = bestParams.tipTaperExp ?? 1.0;
    for (let te = Math.max(1.0, currentTE - 0.5); te <= Math.min(3.0, currentTE + 0.5); te += 0.25) {
      const rounded = Math.round(te * 100) / 100;
      const candidate = { ...bestParams, tipTaperExp: rounded, diameter: fanDiameter };
      if (!isManufacturable(candidate, bestStator)) continue;
      const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
      if (m.meetsRequirement && m.noisedB < bestNoise) {
        bestNoise = m.noisedB;
        bestParams = { ...candidate };
      }
    }

    // Fine-tune serration parameters (Step 5)
    for (const sh of [2, 3, 4, 5]) {
      for (const sw of [1, 2, 3]) {
        const candidate = { ...bestParams, serrationHeight: sh, serrationWavelength: sw, diameter: fanDiameter };
        const m = computePerformance(candidate, room, filter, ductConfig, bestStator);
        if (m.meetsRequirement && m.noisedB < bestNoise) {
          bestNoise = m.noisedB;
          bestParams = { ...candidate };
        }
      }
    }

    if (onProgress) onProgress(bestParams, bestNoise, `Phase 3: Refinement ${pass + 1}/3`);
  }

  // --- Phase 4: Compare with no-stator result ---
  // Only keep stator if it actually helps
  const noStatorResult = optimizeInline(room, filter, inline);
  const noStatorMetrics = computePerformance(noStatorResult.blades, room, filter, ductConfig);
  if (noStatorMetrics.meetsRequirement && noStatorMetrics.noisedB < bestNoise) {
    // Stator doesn't help — return the simpler design
    return {
      blades: noStatorResult.blades,
      duct: noStatorResult.duct,
      stator: { ...DEFAULT_STATOR, enabled: false },
    };
  }

  bestParams.serrations = true;
  bestParams.diameter = fanDiameter;

  return { blades: bestParams, duct: ductConfig, stator: bestStator };
}
