/**
 * Aeroacoustic model for axial fans.
 *
 * Noise sources modeled:
 *   1. Trailing-edge self-noise (BPM model, NASA RP-1218)
 *   2. Turbulent inflow noise (Amiet 1975)
 *   3. Tip vortex noise (Brooks & Marcolini)
 *   4. BPF tonal noise (Gutin/Lowson)
 *   5. LBL vortex shedding noise (BPM, RP-1218 Ch. 6)
 *
 * All sources computed as power spectral density (Pa²/Hz), then
 * integrated over 1/3-octave bandwidth to give band SPL.
 *
 * SPL referenced to p_ref = 20 μPa (ISO 1683).
 *
 * References:
 *   [1] Brooks, Pope, Marcolini, NASA RP-1218, 1989.
 *   [2] Amiet, J. Sound & Vibration, 1975.
 *   [3] Lowson, Proc. Royal Soc. A, 1965.
 *   [4] Howe, J. Sound & Vibration, 1978.
 *   [5] Carolus, "Ventilatoren", 2003.
 */

import { BladeParams, StatorParams } from '../types';
import { BEMResult, BEMStation } from './bem';
import { StatorResult, StatorStation } from './stator';

const RHO = 1.225;
const C_SOUND = 343;
const R_OBS = 1.0;       // observer distance (m), ISO 3745
const P_REF = 2e-5;      // reference pressure (Pa)
const P_REF_SQ = P_REF * P_REF;
const NU = 1.5e-5;       // kinematic viscosity (m²/s)

// 1/3-octave center frequencies (ISO 266)
export const FREQUENCIES = [
  100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000,
];

// 1/3-octave bandwidth: Δf = f_c × (2^(1/6) - 2^(-1/6)) ≈ 0.2316 × f_c
const THIRD_OCT_BW_RATIO = Math.pow(2, 1 / 6) - Math.pow(2, -1 / 6); // 0.2316

// A-weighting corrections per IEC 61672-1
const A_WEIGHT = [
  -19.1, -16.1, -13.4, -10.9, -8.6, -6.6, -4.8, -3.2, -1.9, -0.8,
  0.0, 0.6, 1.0, 1.2, 1.3, 1.2, 1.0, 0.5, -0.1, -1.1, -2.5,
];

export interface NoiseSpectrum {
  frequencies: number[];
  spl_te: number[];
  spl_inflow: number[];
  spl_tip: number[];
  spl_bpf: number[];
  spl_lblvs: number[];
  spl_statorTE: number[];
  spl_interaction: number[];
  spl_total: number[];
  spl_A: number[];
  oaspl: number;
  oaspl_A: number;
}

// ──────────────────────────────────────────────────
// Boundary layer thickness (RP-1218 correlations)
// ──────────────────────────────────────────────────

/** Pressure-side BL displacement thickness (RP-1218 Table 2, tripped) */
function deltaStarPressure(chord: number, re: number, alphaDeg: number): number {
  const logRe = Math.log10(Math.max(re, 1000));
  const delta0 = chord * Math.pow(10, -3.411 + 0.5636 * logRe - 0.0766 * logRe * logRe);
  const alphaCorr = Math.pow(10, -0.04175 * Math.max(alphaDeg, 0) + 0.00106 * alphaDeg * alphaDeg);
  return delta0 * alphaCorr;
}

/** Suction-side BL displacement thickness (RP-1218 Table 2, tripped) */
function deltaStarSuction(chord: number, re: number, alphaDeg: number): number {
  const logRe = Math.log10(Math.max(re, 1000));
  const delta0 = chord * Math.pow(10, -3.411 + 0.5636 * logRe - 0.0766 * logRe * logRe);
  const alpha = Math.max(alphaDeg, 0);
  let alphaCorr: number;
  if (alpha <= 5) {
    alphaCorr = Math.pow(10, 0.0311 * alpha);
  } else if (alpha <= 12.5) {
    alphaCorr = 0.3468 * Math.pow(10, 0.1231 * alpha);
  } else {
    alphaCorr = 5.718 * Math.pow(10, 0.0258 * alpha);
  }
  return delta0 * alphaCorr;
}

// ──────────────────────────────────────────────────
// Spectral shape functions
// ──────────────────────────────────────────────────

/**
 * Normalized spectral shape (Gaussian on log-frequency scale).
 * Returns a value between 0 and 1 representing the fraction of
 * total power in each frequency band. The width parameter σ
 * controls how broadband the source is.
 *
 * This replaces the RP-1218 G-functions which were in dB and
 * implicitly coupled to the calibration constants.
 */
function spectralShape(f: number, f_peak: number, sigma: number): number {
  const logRatio = Math.log10(Math.max(f / f_peak, 0.001));
  return Math.exp(-(logRatio * logRatio) / (2 * sigma * sigma));
}

// ──────────────────────────────────────────────────
// 1. Trailing-edge self-noise (BPM)
// ──────────────────────────────────────────────────

/**
 * BPM TE noise power spectral density (Pa²/Hz) at one station.
 *
 * Physical scaling:
 *   S_pp(f) = ρ²·c²·M^5·δ*·d·D_h / (4π·R²) × spectral_shape(f)
 *
 * where the spectral shape distributes the total power across
 * frequency, peaking at St_peak.
 */
function bpmTrailingEdgePSD(
  station: BEMStation,
  freq: number,
  dr: number,
): number {
  const M = station.vRel / C_SOUND;
  if (M < 0.001) return 0;

  const chord = station.chord;
  const span = dr;

  // BL displacement thicknesses (RP-1218)
  const dsp = deltaStarPressure(chord, station.re, station.alpha);
  const dss = deltaStarSuction(chord, station.re, station.alpha);
  const Dh = 2.0; // hemispherical directivity average

  // Total radiated p² (all frequencies)
  // Pressure side
  const pSqTotal_p = RHO * RHO * C_SOUND * C_SOUND * Math.pow(M, 5) * dsp * span * Dh
    / (4 * Math.PI * R_OBS * R_OBS);

  // Suction side
  const pSqTotal_s = RHO * RHO * C_SOUND * C_SOUND * Math.pow(M, 5) * dss * span * Dh
    / (4 * Math.PI * R_OBS * R_OBS);

  // Peak Strouhal: RP-1218 Eq. 48
  const St_peak = 0.02 * Math.pow(M, -0.6);
  const f_peak_p = St_peak * station.vRel / dsp;
  const f_peak_s = St_peak * station.vRel / dss;

  // Spectral distribution (σ = 0.3 decades, matching BPM width)
  const sigma = 0.3;
  const shape_p = spectralShape(freq, f_peak_p, sigma);
  const shape_s = spectralShape(freq, f_peak_s, sigma);

  // PSD = total_power × shape / normalization_bandwidth
  // The shape integrates to ~σ√(2π)×ln(10)×f_peak in Hz
  const norm_p = sigma * Math.sqrt(2 * Math.PI) * Math.LN10 * f_peak_p;
  const norm_s = sigma * Math.sqrt(2 * Math.PI) * Math.LN10 * f_peak_s;

  return (pSqTotal_p * shape_p / Math.max(norm_p, 1)) +
         (pSqTotal_s * shape_s / Math.max(norm_s, 1));
}

// ──────────────────────────────────────────────────
// 2. Turbulent inflow noise (Amiet)
// ──────────────────────────────────────────────────

/**
 * Amiet inflow noise PSD (Pa²/Hz) at one station.
 *
 * p²(f) = ρ²·U²·M·c·d·Tu²·Φ_vk(K) / (16π²·R²)
 *
 * The von Kármán spectrum Φ is already a proper spectral density.
 */
function amietInflowPSD(
  station: BEMStation,
  freq: number,
  dr: number,
  turbulenceIntensity: number,
  Lambda: number,
): number {
  const M = station.vRel / C_SOUND;
  if (M < 0.001) return 0;

  const chord = station.chord;
  const span = dr;
  const U = station.vRel;
  const Tu = turbulenceIntensity;

  // Wavenumber
  const K = (2 * Math.PI * freq) / U;

  // Von Kármán turbulence spectrum (spectral density in wavenumber space)
  const Ke = 1.339 / Lambda;
  const kRatio = K / Ke;
  const Phi_k = (4 / 9) * (kRatio * kRatio) / Math.pow(1 + kRatio * kRatio, 7 / 3);

  // Convert to frequency spectrum: Φ(f) = Φ(K) × dK/df = Φ(K) × 2π/U
  const Phi_f = Phi_k * (2 * Math.PI / U);

  // Amiet far-field PSD
  const pSq_f = RHO * RHO * U * U * M * chord * span * Tu * Tu * Phi_f
    / (16 * Math.PI * Math.PI * R_OBS * R_OBS);

  // Compactness correction: at low reduced frequency, radiation weakens
  const reducedFreq = K * chord / 2;
  const compactness = reducedFreq < 1 ? reducedFreq * reducedFreq : 1;

  return pSq_f * compactness;
}

// ──────────────────────────────────────────────────
// 3. Tip vortex noise
// ──────────────────────────────────────────────────

/**
 * Tip vortex noise PSD (Pa²/Hz).
 *
 * Total tip vortex power:
 *   p²_total = ρ²·c²·M^5·α²·l_tip / (4π·R²)
 *
 * Distributed spectrally with a peak at St = 0.25 based on tip chord
 * (RP-1218 Fig. 82). Narrower peak than TE noise (σ = 0.25).
 *
 * Saturates at α = 10° (RP-1218 Fig. 83).
 */
function tipVortexPSD(
  tipStation: BEMStation,
  freq: number,
  bladeCount: number,
  taperPct: number,
  tipTaperExp?: number,
): number {
  const M = tipStation.vRel / C_SOUND;
  if (M < 0.001) return 0;

  const alphaSat = 10;
  const alphaEff = Math.min(Math.max(tipStation.alpha, 0), alphaSat);
  const alphaRad = (alphaEff * Math.PI) / 180;

  const chord = tipStation.chord;
  const lTip = chord;

  // Total radiated p² from tip vortex
  const pSqTotal = RHO * RHO * C_SOUND * C_SOUND * Math.pow(M, 5) * alphaRad * alphaRad * lTip
    / (4 * Math.PI * R_OBS * R_OBS);

  // Spectral distribution
  const St_peak = 0.25;
  const f_peak = St_peak * tipStation.vRel / lTip;
  const sigma = 0.25; // narrower than TE noise
  const shape = spectralShape(freq, f_peak, sigma);
  const norm = sigma * Math.sqrt(2 * Math.PI) * Math.LN10 * f_peak;

  let psd = bladeCount * pSqTotal * shape / Math.max(norm, 1);

  // Tip unloading correction: rapid chord taper at the tip weakens the
  // tip vortex by reducing the bound-circulation gradient dΓ/dr.
  // The BEM chord (used above for lTip) already reflects the absolute
  // chord at the tip station. This correction captures the *gradient*
  // effect — how quickly chord drops near the tip — which determines
  // vortex rollup strength. Steeper taper (higher exp) → weaker vortex.
  //
  // Model: correction = (dc/dr at r=0.95)² relative to untapered blade.
  // dc/dr ∝ taper% × exp × r^(exp-1). Normalize by max reasonable value.
  const exp = tipTaperExp ?? 1.0;
  const rEval = 0.95;
  // Chord gradient magnitude at r=0.95 (dimensionless, relative to root chord)
  const gradient = (taperPct / 100) * exp * Math.pow(rEval, exp - 1);
  // More gradient → stronger tip unloading → weaker vortex → less noise
  // Capped at -8 dB (physical limit: vortex never fully eliminated)
  const gradientReduction = Math.min(gradient * gradient, 4); // max factor of 4 → -6 dB
  psd *= 1 / (1 + gradientReduction);

  return psd;
}

// ──────────────────────────────────────────────────
// 4. BPF tonal noise
// ──────────────────────────────────────────────────

/**
 * BPF tonal noise — returns band SPL (dB) directly, not PSD.
 * Tonal sources are discrete, not broadband.
 */
function bpfTonalSPL(
  bem: BEMResult,
  freq: number,
  bladeCount: number,
): number {
  const bpf = (bem.rpm / 60) * bladeCount;
  if (bpf < 1 || bem.stations.length === 0) return -100;

  let totalSpl = -100;

  for (let n = 1; n <= 4; n++) {
    const harmonicFreq = bpf * n;
    const bandLo = freq / 1.122;
    const bandHi = freq * 1.122;

    if (harmonicFreq >= bandLo && harmonicFreq <= bandHi) {
      const omega = (bem.rpm * 2 * Math.PI) / 60;

      // Thrust fluctuation from inflow turbulence (Carolus 2003):
      // T_fluct/blade ≈ 2·Tu × T_steady/blade
      const T_blade = bem.thrust / bladeCount;
      const Tu_inflow = 0.03;
      const T_fluct = T_blade * 2 * Tu_inflow;

      // Gutin far-field p²
      const pSq = bladeCount * T_fluct * T_fluct * omega * omega
        / (16 * Math.PI * Math.PI * R_OBS * R_OBS * C_SOUND * C_SOUND);

      const spl_n = 10 * Math.log10(Math.max(pSq / P_REF_SQ, 1e-20)) - 6 * (n - 1);
      totalSpl = energeticSum(totalSpl, spl_n);
    }
  }

  return totalSpl;
}

// ──────────────────────────────────────────────────
// 5. LBL-VS noise
// ──────────────────────────────────────────────────

/**
 * LBL-VS noise PSD (Pa²/Hz) at one station.
 *
 * Only at Re < 150k (laminar BL). Narrowband peak at vortex
 * shedding frequency f_vs = St·U/δ.
 */
function lblVortexSheddingPSD(
  station: BEMStation,
  freq: number,
  dr: number,
): number {
  const M = station.vRel / C_SOUND;
  if (M < 0.001 || station.re > 150000) return 0;

  const chord = station.chord;
  const span = dr;
  const re = station.re;

  // Laminar BL thickness (Blasius)
  const deltaBL = chord * 5.0 / Math.sqrt(Math.max(re, 500));

  // Total radiated p² (M^5.5 for LBL-VS, RP-1218 Table 3)
  const Dh = 2.0;
  const pSqTotal = RHO * RHO * C_SOUND * C_SOUND * Math.pow(M, 5.5) * deltaBL * span * Dh
    / (4 * Math.PI * R_OBS * R_OBS);

  // Vortex shedding peak frequency
  const Re_delta = station.vRel * deltaBL / NU;
  const St_peak = 0.1 * Math.pow(Math.max(Re_delta, 10), -0.489);
  const f_peak = St_peak * station.vRel / deltaBL;

  // Narrow spectral peak (σ = 0.15 decades — narrower than TE)
  const sigma = 0.15;
  const shape = spectralShape(freq, f_peak, sigma);
  const norm = sigma * Math.sqrt(2 * Math.PI) * Math.LN10 * f_peak;

  let psd = pSqTotal * shape / Math.max(norm, 1);

  // Low-Re enhancement
  if (re < 50000) {
    psd *= 50000 / Math.max(re, 1000);
  }

  return psd;
}

// ──────────────────────────────────────────────────
// Design corrections
// ──────────────────────────────────────────────────

/**
 * Sweep noise reduction (Howe 1991, Envia 2002).
 * Returns dB reduction (positive = quieter).
 *
 * Two mechanisms:
 *   1. Velocity component: TE noise radiates from the velocity component
 *      normal to the trailing edge. Sweep reduces this by cos(Λ).
 *      Since broadband noise ∝ M^5, this gives 50·log₁₀(cos Λ) dB.
 *      (Envia 2002, NASA/TM-2002-211352)
 *
 *   2. Spanwise decorrelation: at high frequencies, sweep decorrelates
 *      turbulent eddies along the span. (Howe 1991, original model)
 */
function sweepCorrection(sweepPct: number, freq: number, chord: number, vRel: number): number {
  if (sweepPct <= 0 || vRel < 0.1) return 0;
  // Inline ducted fans can sustain higher sweep angles (shroud supports blade tip).
  // Map 0–100% to 0–45° (axial fan practical limit with duct support).
  const sweepAngle = (sweepPct / 100) * 45 * (Math.PI / 180);

  // 1. Velocity component reduction (frequency-independent, dominant term)
  const cosLambda = Math.cos(sweepAngle);
  const machReduction = -50 * Math.log10(Math.max(cosLambda, 0.5)); // positive = quieter

  // 2. Spanwise decorrelation (frequency-dependent, additive)
  const decorrelation = (freq * chord * Math.sin(sweepAngle)) / vRel;
  const decorReduction = 10 * Math.log10(1 + decorrelation * decorrelation);

  return Math.min(machReduction + decorReduction, 8);
}

/**
 * Serration noise reduction (Howe 1991, Gruber et al. 2012).
 * Returns dB reduction.
 */
function serrationCorrection(
  chord: number, re: number, alpha: number,
  heightMult: number = 3, wavelengthMult: number = 2,
): number {
  const dss = deltaStarSuction(chord, re, alpha);
  const h = heightMult * dss;
  const lambda = wavelengthMult * dss;
  const ratio = 4 * h / lambda;
  return Math.min(10 * Math.log10(1 + ratio * ratio), 8);
}

// ──────────────────────────────────────────────────
// Utilities
// ──────────────────────────────────────────────────

function energeticSum(spl1: number, spl2: number): number {
  return 10 * Math.log10(Math.pow(10, spl1 / 10) + Math.pow(10, spl2 / 10));
}

function energeticSumArray(spls: number[]): number {
  let sum = 0;
  for (const spl of spls) {
    sum += Math.pow(10, spl / 10);
  }
  return 10 * Math.log10(Math.max(sum, 1e-20));
}

/**
 * Convert PSD (Pa²/Hz) to band SPL (dB re 20 μPa) for a 1/3-octave band.
 */
function psdToBandSPL(psd: number, freqCenter: number): number {
  const bandwidth = THIRD_OCT_BW_RATIO * freqCenter;
  const pSqBand = psd * bandwidth;
  return 10 * Math.log10(Math.max(pSqBand / P_REF_SQ, 1e-20));
}

// ──────────────────────────────────────────────────
// 6. Stator trailing-edge noise
// ──────────────────────────────────────────────────

/**
 * Stator TE noise PSD (Pa²/Hz) at one stator station.
 * Same BPM model as rotor TE noise but using stator vane data.
 * Typically 5–10 dB quieter than rotor due to lower relative velocity.
 */
function statorTEPSD(
  station: StatorStation,
  freq: number,
  dr: number,
): number {
  const M = station.vRel / C_SOUND;
  if (M < 0.001) return 0;

  const chord = station.chord;
  const span = dr;
  const re = station.re;
  const alphaDeg = Math.abs(station.alpha);

  const dsp = deltaStarPressure(chord, re, alphaDeg);
  const dss = deltaStarSuction(chord, re, alphaDeg);
  const Dh = 2.0;

  const pSqTotal_p = RHO * RHO * C_SOUND * C_SOUND * Math.pow(M, 5) * dsp * span * Dh
    / (4 * Math.PI * R_OBS * R_OBS);
  const pSqTotal_s = RHO * RHO * C_SOUND * C_SOUND * Math.pow(M, 5) * dss * span * Dh
    / (4 * Math.PI * R_OBS * R_OBS);

  const St_peak = 0.02 * Math.pow(M, -0.6);
  const f_peak_p = St_peak * station.vRel / dsp;
  const f_peak_s = St_peak * station.vRel / dss;

  const sigma = 0.3;
  const shape_p = spectralShape(freq, f_peak_p, sigma);
  const shape_s = spectralShape(freq, f_peak_s, sigma);

  const norm_p = sigma * Math.sqrt(2 * Math.PI) * Math.LN10 * f_peak_p;
  const norm_s = sigma * Math.sqrt(2 * Math.PI) * Math.LN10 * f_peak_s;

  return (pSqTotal_p * shape_p / Math.max(norm_p, 1)) +
         (pSqTotal_s * shape_s / Math.max(norm_s, 1));
}

// ──────────────────────────────────────────────────
// 7. Rotor-stator interaction tones (Tyler & Sofrin)
// ──────────────────────────────────────────────────

/**
 * Rotor-stator interaction tone SPL.
 *
 * Interaction frequency: f = rpm/60 × (B_rotor + B_stator)
 * SPL scales with wake deficit velocity² and decays exponentially
 * with axial gap.
 *
 * Reference: Tyler & Sofrin, SAE 1962.
 */
function rotorStatorInteractionSPL(
  bem: BEMResult,
  freq: number,
  rotorBlades: number,
  statorBlades: number,
  axialGapM: number,
): number {
  if (bem.stations.length === 0 || bem.rpm < 1) return -100;

  const interactionFreq = (bem.rpm / 60) * (rotorBlades + statorBlades);
  if (interactionFreq < 1) return -100;

  // Check if this frequency band contains the interaction tone
  const bandLo = freq / 1.122;
  const bandHi = freq * 1.122;
  if (interactionFreq < bandLo || interactionFreq > bandHi) return -100;

  // Mean axial and wake velocity
  let vAxialMean = 0;
  let vWakeMean = 0;
  for (const st of bem.stations) {
    const vAx = st.vRel * Math.sin(st.phi);
    vAxialMean += vAx;
    // Wake deficit: ~10% of relative velocity (typical for thin blades)
    vWakeMean += 0.10 * st.vRel;
  }
  vAxialMean /= bem.stations.length;
  vWakeMean /= bem.stations.length;

  // Sound pressure from interaction
  // p² ∝ (ρ × v_wake)² × exp(-2π × gap × f / v_axial)
  const pSq = (RHO * vWakeMean) * (RHO * vWakeMean)
    * Math.exp(-2 * Math.PI * axialGapM * interactionFreq / Math.max(vAxialMean, 0.1))
    / (4 * Math.PI * R_OBS * R_OBS);

  return 10 * Math.log10(Math.max(pSq / P_REF_SQ, 1e-20));
}

// ──────────────────────────────────────────────────
// Main spectrum computation
// ──────────────────────────────────────────────────

export function computeNoiseSpectrum(
  bem: BEMResult,
  blades: BladeParams,
  turbulenceIntensity: number = 0.03,
  stator?: StatorParams,
  statorResult?: StatorResult,
): NoiseSpectrum {
  const B = blades.bladeCount;
  const numStations = bem.stations.length;

  if (numStations === 0) {
    return emptySpectrum();
  }

  const span = bem.stations[numStations - 1].r - bem.stations[0].r;
  const dr = span / numStations;

  // Turbulence integral length scale (Lysak 2006)
  const tipR = bem.stations[numStations - 1].r;
  const hubR = bem.stations[0].r;
  const Dh = 2 * (tipR - hubR);
  const Lambda = 0.42 * Dh;

  const midStation = bem.stations[Math.floor(numStations / 2)];

  const hasStator = stator?.enabled && statorResult && statorResult.stations.length > 0;

  const spl_te: number[] = [];
  const spl_inflow: number[] = [];
  const spl_tip: number[] = [];
  const spl_bpf: number[] = [];
  const spl_lblvs: number[] = [];
  const spl_statorTE: number[] = [];
  const spl_interaction: number[] = [];
  const spl_total: number[] = [];
  const spl_A: number[] = [];

  for (let fi = 0; fi < FREQUENCIES.length; fi++) {
    const freq = FREQUENCIES[fi];

    // Sum PSD across all stations
    let te_psd = 0;
    let inflow_psd = 0;
    let lblvs_psd = 0;

    for (const station of bem.stations) {
      te_psd += bpmTrailingEdgePSD(station, freq, dr);
      inflow_psd += amietInflowPSD(station, freq, dr, turbulenceIntensity, Lambda);
      lblvs_psd += lblVortexSheddingPSD(station, freq, dr);
    }

    // Multiply by blade count (all blades contribute independently)
    te_psd *= B;
    inflow_psd *= B;
    lblvs_psd *= B;

    // Tip vortex (outermost station, already multiplied by B inside)
    const tipStation = bem.stations[numStations - 1];
    const tip_psd = tipVortexPSD(tipStation, freq, B, blades.taper, blades.tipTaperExp);

    // Convert PSDs to band SPL
    let te_spl = psdToBandSPL(te_psd, freq);
    let inflow_spl = psdToBandSPL(inflow_psd, freq);
    let tip_spl = psdToBandSPL(tip_psd, freq);
    const lblvs_spl = psdToBandSPL(lblvs_psd, freq);

    // BPF tonal (already in dB)
    const bpf_spl = bpfTonalSPL(bem, freq, B);

    // Design corrections — sweep reduces all broadband sources
    // (velocity component normal to TE is reduced by cos(Λ))
    const sweepReduction = sweepCorrection(blades.sweep, freq, midStation.chord, midStation.vRel);
    te_spl -= sweepReduction;
    inflow_spl -= sweepReduction;
    tip_spl -= sweepReduction;
    if (blades.serrations) {
      te_spl -= serrationCorrection(
        midStation.chord, midStation.re, midStation.alpha,
        blades.serrationHeight ?? 3, blades.serrationWavelength ?? 2,
      );
    }

    // Stator noise sources
    let statorTE_spl = -100;
    let interaction_spl = -100;

    if (hasStator) {
      // Stator trailing-edge noise
      let statorTE_psd = 0;
      const statorDr = span / statorResult.stations.length;
      for (const sStation of statorResult.stations) {
        statorTE_psd += statorTEPSD(sStation, freq, statorDr);
      }
      statorTE_psd *= stator.bladeCount;
      statorTE_spl = psdToBandSPL(statorTE_psd, freq);

      // Apply sweep correction to stator TE noise
      if (stator.sweep > 0) {
        const midStator = statorResult.stations[Math.floor(statorResult.stations.length / 2)];
        statorTE_spl -= sweepCorrection(stator.sweep, freq, midStator.chord, midStator.vRel);
      }

      // Rotor-stator interaction tones
      const axialGapM = stator.axialGap / 1000;
      interaction_spl = rotorStatorInteractionSPL(
        bem, freq, blades.bladeCount, stator.bladeCount, axialGapM,
      );
    }

    spl_te.push(te_spl);
    spl_inflow.push(inflow_spl);
    spl_tip.push(tip_spl);
    spl_bpf.push(bpf_spl);
    spl_lblvs.push(lblvs_spl);
    spl_statorTE.push(statorTE_spl);
    spl_interaction.push(interaction_spl);

    const sources = [te_spl, inflow_spl, tip_spl, bpf_spl, lblvs_spl];
    if (hasStator) {
      sources.push(statorTE_spl, interaction_spl);
    }
    const total = energeticSumArray(sources);
    spl_total.push(total);
    spl_A.push(total + A_WEIGHT[fi]);
  }

  const oaspl = energeticSumArray(spl_total);
  const oaspl_A = energeticSumArray(spl_A);

  return {
    frequencies: FREQUENCIES,
    spl_te,
    spl_inflow,
    spl_tip,
    spl_bpf,
    spl_lblvs,
    spl_statorTE,
    spl_interaction,
    spl_total,
    spl_A,
    oaspl,
    oaspl_A,
  };
}

function emptySpectrum(): NoiseSpectrum {
  const zeros = FREQUENCIES.map(() => -100);
  return {
    frequencies: FREQUENCIES,
    spl_te: [...zeros],
    spl_inflow: [...zeros],
    spl_tip: [...zeros],
    spl_bpf: [...zeros],
    spl_lblvs: [...zeros],
    spl_statorTE: [...zeros],
    spl_interaction: [...zeros],
    spl_total: [...zeros],
    spl_A: [...zeros],
    oaspl: 0,
    oaspl_A: 0,
  };
}
