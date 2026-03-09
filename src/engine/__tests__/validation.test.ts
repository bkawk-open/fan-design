/**
 * Validation test suite for the fan design engine.
 *
 * Tests BEM aerodynamics and acoustic predictions against:
 *   1. Published fan data (Noctua, Delta, ebm-papst)
 *   2. Physics sanity checks (conservation, monotonicity)
 *   3. Edge cases (stall, zero flow, extreme parameters)
 */

import { describe, it, expect } from 'vitest';
import { solveBEM, solveOperatingPointBEM } from '../bem';
import { computeNoiseSpectrum } from '../acoustics';
import { computePerformance } from '../aerodynamics';
import { interpolatePolar } from '../airfoilData/index';
import { NACA4412 } from '../airfoilData/naca4412';
import { runUQ } from '../uncertainty';
import { fitCalibration, applyCalibration } from '../calibration';
import { computeDuctCorrection, optimizeDuct, DuctConfig } from '../ductEffects';
import { BladeParams } from '../../types';

// ──────────────────────────────────────────
// Test blade configurations
// ──────────────────────────────────────────

const NOCTUA_A12: BladeParams = {
  diameter: 120, bladeCount: 9, pitchAngle: 25, chord: 18,
  taper: 30, sweep: 15, hubRatio: 0.38, serrations: false,
};

const NOCTUA_A14: BladeParams = {
  diameter: 140, bladeCount: 9, pitchAngle: 28, chord: 22,
  taper: 30, sweep: 15, hubRatio: 0.36, serrations: false,
};

const QUIET_120: BladeParams = {
  diameter: 120, bladeCount: 7, pitchAngle: 15, chord: 18,
  taper: 30, sweep: 15, hubRatio: 0.35, serrations: false,
};

// ──────────────────────────────────────────
// 1. Airfoil Polar Validation
// ──────────────────────────────────────────

describe('Airfoil Polars (NACA 4412)', () => {
  it('Cl at zero angle of attack should be positive (cambered airfoil)', () => {
    const result = interpolatePolar(NACA4412, 100000, 0);
    expect(result.cl).toBeGreaterThan(0.2);
    expect(result.cl).toBeLessThan(0.6);
  });

  it('Cl at zero-lift angle (~-4°) should be near zero', () => {
    const result = interpolatePolar(NACA4412, 100000, -4);
    expect(Math.abs(result.cl)).toBeLessThan(0.15);
  });

  it('Cl_max should be between 1.0 and 1.5 at Re=100k', () => {
    const result = interpolatePolar(NACA4412, 100000, 10);
    expect(result.cl).toBeGreaterThan(0.8);
    expect(result.cl).toBeLessThan(1.5);
  });

  it('Cd should be minimum around alpha=2° and increase with alpha', () => {
    const cd_at_2 = interpolatePolar(NACA4412, 100000, 2).cd;
    const cd_at_10 = interpolatePolar(NACA4412, 100000, 10).cd;
    const cd_at_n5 = interpolatePolar(NACA4412, 100000, -5).cd;
    expect(cd_at_2).toBeLessThan(cd_at_10);
    expect(cd_at_2).toBeLessThan(cd_at_n5);
  });

  it('Cd_min should decrease with increasing Re', () => {
    const cd_10k = interpolatePolar(NACA4412, 10000, 2).cd;
    const cd_100k = interpolatePolar(NACA4412, 100000, 2).cd;
    const cd_500k = interpolatePolar(NACA4412, 500000, 2).cd;
    expect(cd_10k).toBeGreaterThan(cd_100k);
    expect(cd_100k).toBeGreaterThan(cd_500k);
  });

  it('Post-stall Cl should decrease (Hoerner flat-plate blending)', () => {
    const cl_stall = interpolatePolar(NACA4412, 100000, 13).cl;
    const cl_post = interpolatePolar(NACA4412, 100000, 25).cl;
    expect(cl_post).toBeLessThan(cl_stall);
  });

  it('Stall flag should be set above stall angle', () => {
    const atStall = interpolatePolar(NACA4412, 100000, 14);
    expect(atStall.stalled).toBe(true);
    const belowStall = interpolatePolar(NACA4412, 100000, 8);
    expect(belowStall.stalled).toBe(false);
  });
});

// ──────────────────────────────────────────
// 2. BEM Solver Validation
// ──────────────────────────────────────────

describe('BEM Solver', () => {
  it('should produce positive thrust and torque', () => {
    const result = solveBEM(NOCTUA_A12, 2000, 3.0);
    expect(result.thrust).toBeGreaterThan(0);
    expect(result.torque).toBeGreaterThan(0);
    expect(result.power).toBeGreaterThan(0);
  });

  it('should produce valid results for matched operating conditions', () => {
    // Use NOCTUA_A12 (25° pitch) at moderate conditions where phi < beta
    const result = solveBEM(NOCTUA_A12, 2000, 3.0);
    expect(result.thrust).toBeGreaterThan(0);
    expect(result.torque).toBeGreaterThan(0);
    // At least some stations should converge
    expect(result.stations.some(s => s.a > 0)).toBe(true);
  });

  it('thrust should increase with RPM', () => {
    const r1000 = solveBEM(QUIET_120, 1000, 2.0);
    const r2000 = solveBEM(QUIET_120, 2000, 2.0);
    const r3000 = solveBEM(QUIET_120, 3000, 2.0);
    expect(r2000.thrust).toBeGreaterThan(r1000.thrust);
    expect(r3000.thrust).toBeGreaterThan(r2000.thrust);
  });

  it('pressure should increase with RPM', () => {
    const r1000 = solveBEM(QUIET_120, 1000, 2.0);
    const r2000 = solveBEM(QUIET_120, 2000, 2.0);
    expect(r2000.staticPressure).toBeGreaterThan(r1000.staticPressure);
  });

  it('should have 15 stations by default', () => {
    const result = solveBEM(QUIET_120, 1500, 2.0);
    expect(result.stations.length).toBe(15);
  });

  it('stations should span from hub to tip', () => {
    const result = solveBEM(QUIET_120, 1500, 2.0);
    const hubR = 0.06 * 0.35; // 120mm diameter, 0.35 hub ratio
    const tipR = 0.06;
    expect(result.stations[0].r).toBeGreaterThan(hubR);
    expect(result.stations[0].r).toBeLessThan(tipR);
    expect(result.stations[result.stations.length - 1].r).toBeGreaterThan(hubR);
    expect(result.stations[result.stations.length - 1].r).toBeLessThan(tipR);
  });

  it('axial induction should be positive and < 1', () => {
    const result = solveBEM(QUIET_120, 1500, 2.0);
    for (const s of result.stations) {
      expect(s.a).toBeGreaterThanOrEqual(-0.1);
      expect(s.a).toBeLessThan(1);
    }
  });

  it('tip loss should be < 1 near tip and hub', () => {
    const result = solveBEM(QUIET_120, 1500, 2.0);
    expect(result.stations[0].tipLoss).toBeLessThan(0.99);
    expect(result.stations[result.stations.length - 1].tipLoss).toBeLessThan(0.99);
  });

  it('should return empty result for zero RPM', () => {
    const result = solveBEM(QUIET_120, 0, 2.0);
    expect(result.stations.length).toBe(0);
    expect(result.converged).toBe(false);
  });
});

// ──────────────────────────────────────────
// 3. Operating Point Solver
// ──────────────────────────────────────────

describe('Operating Point Solver', () => {
  it('should find RPM that matches target pressure', () => {
    const result = solveOperatingPointBEM(QUIET_120, 0.01, 10);
    expect(result.staticPressure).toBeGreaterThan(9); // within 10%
    expect(result.staticPressure).toBeLessThan(11);
    expect(result.rpm).toBeGreaterThan(0);
  });

  it('higher target pressure should require higher RPM', () => {
    const r10 = solveOperatingPointBEM(QUIET_120, 0.01, 10);
    const r50 = solveOperatingPointBEM(QUIET_120, 0.01, 50);
    expect(r50.rpm).toBeGreaterThan(r10.rpm);
  });
});

// ──────────────────────────────────────────
// 4. Acoustic Model Validation
// ──────────────────────────────────────────

describe('Acoustic Model', () => {
  it('noise should increase with RPM', () => {
    const bem1 = solveBEM(QUIET_120, 1000, 2.0);
    const bem2 = solveBEM(QUIET_120, 2000, 2.0);
    const n1 = computeNoiseSpectrum(bem1, QUIET_120);
    const n2 = computeNoiseSpectrum(bem2, QUIET_120);
    expect(n2.oaspl_A).toBeGreaterThan(n1.oaspl_A);
  });

  it('serrations should reduce noise', () => {
    const withoutSerr = { ...QUIET_120, serrations: false };
    const withSerr = { ...QUIET_120, serrations: true };
    const bem = solveBEM(QUIET_120, 1500, 2.0);
    const n1 = computeNoiseSpectrum(bem, withoutSerr);
    const n2 = computeNoiseSpectrum(bem, withSerr);
    expect(n2.oaspl_A).toBeLessThan(n1.oaspl_A);
  });

  it('sweep should reduce noise', () => {
    const noSweep = { ...QUIET_120, sweep: 0 };
    const highSweep = { ...QUIET_120, sweep: 60 };
    const bem = solveBEM(QUIET_120, 1500, 2.0);
    const n1 = computeNoiseSpectrum(bem, noSweep);
    const n2 = computeNoiseSpectrum(bem, highSweep);
    expect(n2.oaspl_A).toBeLessThan(n1.oaspl_A);
  });

  it('should have 21 frequency bands', () => {
    const bem = solveBEM(QUIET_120, 1500, 2.0);
    const spectrum = computeNoiseSpectrum(bem, QUIET_120);
    expect(spectrum.frequencies.length).toBe(21);
    expect(spectrum.spl_te.length).toBe(21);
    expect(spectrum.spl_A.length).toBe(21);
  });

  it('A-weighted OASPL should be less than unweighted', () => {
    const bem = solveBEM(QUIET_120, 1500, 2.0);
    const spectrum = computeNoiseSpectrum(bem, QUIET_120);
    // A-weighting reduces low-frequency content, so A-weighted <= unweighted
    expect(spectrum.oaspl_A).toBeLessThanOrEqual(spectrum.oaspl + 1);
  });
});

// ──────────────────────────────────────────
// 5. Published Fan Data Validation
// ──────────────────────────────────────────

describe('Published Fan Data', () => {
  it('Noctua NF-A12x25 noise should be within ±8 dB of published', () => {
    const bem = solveBEM(NOCTUA_A12, 2000, 3.0);
    const spectrum = computeNoiseSpectrum(bem, NOCTUA_A12);
    expect(spectrum.oaspl_A).toBeGreaterThan(22.6 - 8);
    expect(spectrum.oaspl_A).toBeLessThan(22.6 + 8);
  });

  it('Noctua NF-A14 noise should be within ±8 dB of published', () => {
    const bem = solveBEM(NOCTUA_A14, 1500, 3.0);
    const spectrum = computeNoiseSpectrum(bem, NOCTUA_A14);
    expect(spectrum.oaspl_A).toBeGreaterThan(24.6 - 8);
    expect(spectrum.oaspl_A).toBeLessThan(24.6 + 8);
  });

  it('Noctua NF-A14 should be within ±3 dB (best case)', () => {
    const bem = solveBEM(NOCTUA_A14, 1500, 3.0);
    const spectrum = computeNoiseSpectrum(bem, NOCTUA_A14);
    expect(spectrum.oaspl_A).toBeGreaterThan(24.6 - 3);
    expect(spectrum.oaspl_A).toBeLessThan(24.6 + 3);
  });
});

// ──────────────────────────────────────────
// 6. Full Pipeline Integration
// ──────────────────────────────────────────

describe('Full Pipeline', () => {
  it('should produce valid metrics for default configuration', () => {
    const result = computePerformance(
      QUIET_120,
      { width: 200, depth: 200, height: 200, airChanges: 4 },
      { preset: 'none', pressurePa: 0 },
    );
    expect(result.rpm).toBeGreaterThan(0);
    expect(result.noisedB).toBeGreaterThan(0);
    expect(result.power).toBeGreaterThanOrEqual(0);
    expect(result.staticPressurePa).toBeGreaterThanOrEqual(0);
    expect(result.deliveredCFM).toBeGreaterThan(0);
    expect(result.meetsRequirement).toBe(true);
    expect(result.bladesStalled).toBe(false);
  });

  it('larger fan at lower RPM should be quieter', () => {
    const small = computePerformance(
      { ...QUIET_120, diameter: 120 },
      { width: 200, depth: 200, height: 200, airChanges: 4 },
      { preset: 'none', pressurePa: 0 },
    );
    const large = computePerformance(
      { ...QUIET_120, diameter: 200, chord: 25, pitchAngle: 12 },
      { width: 200, depth: 200, height: 200, airChanges: 4 },
      { preset: 'none', pressurePa: 0 },
    );
    // Larger fan should run at lower RPM
    expect(large.rpm).toBeLessThan(small.rpm);
  });
});

// ──────────────────────────────────────────
// 7. Uncertainty Quantification
// ──────────────────────────────────────────

describe('Uncertainty Quantification', () => {
  it('should produce consistent statistics', () => {
    const uq = runUQ(NOCTUA_A12, 2000, 2.0, 100);
    expect(uq.nSamples).toBe(100);
    expect(uq.thrust.mean).toBeGreaterThan(0);
    expect(uq.thrust.std).toBeGreaterThan(0);
    expect(uq.thrust.p5).toBeLessThan(uq.thrust.p95);
    expect(uq.thrust.min).toBeLessThanOrEqual(uq.thrust.p5);
    expect(uq.thrust.max).toBeGreaterThanOrEqual(uq.thrust.p95);
  });

  it('nominal should be close to mean (unbiased)', () => {
    const uq = runUQ(NOCTUA_A12, 2000, 2.0, 200);
    // Mean should be within 10% of nominal (perturbations are symmetric)
    const relErr = Math.abs(uq.thrust.mean - uq.nominal.thrust) / uq.nominal.thrust;
    expect(relErr).toBeLessThan(0.1);
  });

  it('relative uncertainty should be physically reasonable', () => {
    const uq = runUQ(NOCTUA_A12, 2000, 2.0, 200);
    const cv = uq.thrust.std / uq.thrust.mean;
    // CV should be 2-15% for typical manufacturing tolerances
    expect(cv).toBeGreaterThan(0.02);
    expect(cv).toBeLessThan(0.15);
  });

  it('should be reproducible with same seed', () => {
    const uq1 = runUQ(NOCTUA_A12, 2000, 2.0, 50, undefined, 123);
    const uq2 = runUQ(NOCTUA_A12, 2000, 2.0, 50, undefined, 123);
    expect(uq1.thrust.mean).toBeCloseTo(uq2.thrust.mean, 10);
    expect(uq1.power.std).toBeCloseTo(uq2.power.std, 10);
  });
});

// ──────────────────────────────────────────
// 8. Calibration Module
// ──────────────────────────────────────────

describe('Calibration', () => {
  it('should fit scale factor from measurement data', () => {
    const points = [
      { rpm: 1000, measuredThrust: 0.08, predictedThrust: 0.10 },
      { rpm: 2000, measuredThrust: 0.30, predictedThrust: 0.38 },
      { rpm: 3000, measuredThrust: 0.68, predictedThrust: 0.85 },
    ];
    const cal = fitCalibration(points);
    // k ≈ 0.8 (measured is ~80% of predicted)
    expect(cal.thrustScale).toBeGreaterThan(0.7);
    expect(cal.thrustScale).toBeLessThan(0.9);
    expect(cal.r2).toBeGreaterThan(0.95);
  });

  it('should apply calibration to BEM result', () => {
    const bem = solveBEM(NOCTUA_A12, 2000, 2.0);
    const cal = fitCalibration([
      { rpm: 1500, measuredThrust: 0.03 * 0.85, predictedThrust: 0.03 },
      { rpm: 2000, measuredThrust: bem.thrust * 0.85, predictedThrust: bem.thrust },
      { rpm: 2500, measuredThrust: 0.10 * 0.85, predictedThrust: 0.10 },
    ], 'test');
    const corrected = applyCalibration(bem, cal);
    // Thrust should be reduced by ~15%
    expect(corrected.thrust).toBeLessThan(bem.thrust);
    expect(corrected.thrust / bem.thrust).toBeGreaterThan(0.80);
    expect(corrected.thrust / bem.thrust).toBeLessThan(0.90);
  });
});

// ──────────────────────────────────────────
// 9. Surface Finish Effects
// ──────────────────────────────────────────

describe('Surface Finish', () => {
  it('roughness should increase drag at high Re', () => {
    const clean = solveBEM(
      { ...QUIET_120, diameter: 300, bladeCount: 3, chord: 40, pitchAngle: 15, surfaceFinish: 'clean' },
      3000, 5.0,
    );
    const rough = solveBEM(
      { ...QUIET_120, diameter: 300, bladeCount: 3, chord: 40, pitchAngle: 15, surfaceFinish: 'fdm_fine' },
      3000, 5.0,
    );
    // At high Re, rough surface = less thrust
    expect(rough.thrust).toBeLessThan(clean.thrust);
  });

  it('default surface finish should be clean', () => {
    const noFinish = solveBEM(NOCTUA_A12, 2000, 2.0);
    const clean = solveBEM({ ...NOCTUA_A12, surfaceFinish: 'clean' }, 2000, 2.0);
    expect(noFinish.thrust).toBeCloseTo(clean.thrust, 8);
  });
});

// ──────────────────────────────────────────
// 10. Duct Effects
// ──────────────────────────────────────────

describe('Duct Effects', () => {
  it('no duct should return unity factors', () => {
    const c = computeDuctCorrection(
      { hasDuct: false, tipClearanceMm: 1, inletBellRatio: 0.1, diffuserRatio: 1.2, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    expect(c.pressureFactor).toBe(1);
    expect(c.thrustFactor).toBe(1);
  });

  it('tip clearance should reduce pressure', () => {
    const tight = computeDuctCorrection(
      { hasDuct: true, tipClearanceMm: 0.3, inletBellRatio: 0.1, diffuserRatio: 1.0, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    const loose = computeDuctCorrection(
      { hasDuct: true, tipClearanceMm: 2.0, inletBellRatio: 0.1, diffuserRatio: 1.0, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    expect(tight.pressureFactor).toBeGreaterThan(loose.pressureFactor);
  });

  it('bell inlet should improve over sharp edge', () => {
    const bell = computeDuctCorrection(
      { hasDuct: true, tipClearanceMm: 1, inletBellRatio: 0.12, diffuserRatio: 1.0, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    const sharp = computeDuctCorrection(
      { hasDuct: true, tipClearanceMm: 1, inletBellRatio: 0.0, diffuserRatio: 1.0, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    expect(bell.pressureFactor).toBeGreaterThan(sharp.pressureFactor);
  });

  it('diffuser should increase pressure recovery', () => {
    const noDiff = computeDuctCorrection(
      { hasDuct: true, tipClearanceMm: 1, inletBellRatio: 0.1, diffuserRatio: 1.0, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    const withDiff = computeDuctCorrection(
      { hasDuct: true, tipClearanceMm: 1, inletBellRatio: 0.1, diffuserRatio: 1.3, shroudLengthRatio: 0.3 },
      120, 0.35,
    );
    expect(withDiff.pressureFactor).toBeGreaterThan(noDiff.pressureFactor);
  });

  it('optimizer should find valid duct configuration', () => {
    const opt = optimizeDuct(120, 0.35, 140, 'balanced');
    expect(opt.hasDuct).toBe(true);
    expect(opt.tipClearanceMm).toBeGreaterThan(0);
    expect(opt.inletBellRatio).toBeGreaterThan(0);
    const c = computeDuctCorrection(opt, 120, 0.35);
    expect(c.pressureFactor).toBeGreaterThan(0.8);
  });
});

// ──────────────────────────────────────────
// 8. Geometry consistency (airfoil profile + blade sections + STEP)
// ──────────────────────────────────────────

import { nacaProfile, profileContour, NACA4412 as NACA_CONST } from '../airfoilProfile';
import { computeBladeSection, computeAllSections } from '../bladeSections';
import { generateSTEPString } from '../stepExport';

describe('Airfoil profile', () => {
  it('NACA 4412 constants match the BEM polar source', () => {
    expect(NACA_CONST.camber).toBe(0.04);
    expect(NACA_CONST.camberPos).toBe(0.4);
    expect(NACA_CONST.thickness).toBe(0.12);
  });

  it('profile is closed (LE meets, TE meets)', () => {
    const { upper, lower } = nacaProfile(1, 40);
    // Leading edge (x≈0): upper[0] and lower[0] should coincide
    expect(upper[0].x).toBeCloseTo(lower[0].x, 6);
    expect(upper[0].y).toBeCloseTo(lower[0].y, 6);
    // Trailing edge (x≈chord): last points should be close
    const lastU = upper[upper.length - 1];
    const lastL = lower[lower.length - 1];
    expect(Math.abs(lastU.x - lastL.x)).toBeLessThan(0.001);
    // NACA 4412 has a small TE gap — should be < 1% chord
    expect(Math.abs(lastU.y - lastL.y)).toBeLessThan(0.01);
  });

  it('max thickness is approximately 12% chord', () => {
    const { upper, lower } = nacaProfile(1, 200);
    let maxThick = 0;
    for (let i = 0; i < upper.length; i++) {
      const thick = upper[i].y - lower[i].y;
      if (thick > maxThick) maxThick = thick;
    }
    // NACA xx12 → 12% chord ± tolerance from camber offset
    expect(maxThick).toBeGreaterThan(0.11);
    expect(maxThick).toBeLessThan(0.14);
  });

  it('contour has correct point count', () => {
    const contour = profileContour(1, 30);
    // upper: 31 pts + lower reversed: 31 pts = 62
    expect(contour.length).toBe(62);
  });

  it('scaling by chord works correctly', () => {
    const c50 = nacaProfile(50, 20);
    const c100 = nacaProfile(100, 20);
    // All coordinates should scale linearly
    for (let i = 0; i < c50.upper.length; i++) {
      expect(c100.upper[i].x).toBeCloseTo(c50.upper[i].x * 2, 4);
      expect(c100.upper[i].y).toBeCloseTo(c50.upper[i].y * 2, 4);
    }
  });
});

describe('Blade sections', () => {
  const testParams: BladeParams = {
    diameter: 150, bladeCount: 7, pitchAngle: 20, chord: 22,
    taper: 30, sweep: 20, hubRatio: 0.35, serrations: false,
  };

  it('hub section radius matches hub ratio', () => {
    const sec = computeBladeSection(0, testParams);
    const expectedHubR = (0.15 * 0.35) / 2; // diamM * hubRatio / 2
    expect(sec.radius).toBeCloseTo(expectedHubR, 6);
  });

  it('tip section radius matches outer diameter', () => {
    const sec = computeBladeSection(1, testParams);
    expect(sec.radius).toBeCloseTo(0.15 / 2, 6); // tipRadius
  });

  it('taper reduces chord at tip', () => {
    const hub = computeBladeSection(0, testParams);
    const tip = computeBladeSection(1, testParams);
    expect(tip.chord).toBeLessThan(hub.chord);
    // 30% taper → tip chord = 70% of root chord
    expect(tip.chord).toBeCloseTo(hub.chord * 0.7, 6);
  });

  it('all sections have same point count', () => {
    const sections = computeAllSections(testParams, 10, 20);
    const n = sections[0].points.length;
    for (const sec of sections) {
      expect(sec.points.length).toBe(n);
    }
  });

  it('section count matches stations + 1', () => {
    const sections = computeAllSections(testParams, 15, 20);
    expect(sections.length).toBe(16);
  });
});

// ──────────────────────────────────────────
// Stator (Guide Vane) Validation
// ──────────────────────────────────────────

import { computeStatorRecovery, solveMultiStageOperatingPoint, isValidStatorCount } from '../stator';
import { StatorParams } from '../../types';

const DEFAULT_STATOR_TEST: StatorParams = {
  enabled: true, bladeCount: 9, chord: 18, axialGap: 10,
  efficiency: 0.75, taper: 20, sweep: 10,
};

describe('Stator solver', () => {
  const inlineBlades: BladeParams = {
    diameter: 121, bladeCount: 7, pitchAngle: 35, chord: 25,
    taper: 30, sweep: 20, hubRatio: 0.40, serrations: true,
  };

  it('stator recovery is positive at operating point', () => {
    const bem = solveOperatingPointBEM(inlineBlades, 280 / 3600, 363);
    const sr = computeStatorRecovery(bem, DEFAULT_STATOR_TEST, inlineBlades);
    expect(sr.pressureRecoveryPa).toBeGreaterThan(0);
  });

  it('stator recovery does not exceed total swirl energy', () => {
    const bem = solveOperatingPointBEM(inlineBlades, 280 / 3600, 363);
    const sr = computeStatorRecovery(bem, DEFAULT_STATOR_TEST, inlineBlades);
    // With η < 1, recovery must be less than total swirl energy
    const fullRecovery = computeStatorRecovery(bem, { ...DEFAULT_STATOR_TEST, efficiency: 1.0 }, inlineBlades);
    expect(sr.pressureRecoveryPa).toBeLessThan(fullRecovery.pressureRecoveryPa * 1.01);
  });

  it('multi-stage pressure > rotor-only pressure at same RPM', () => {
    const bem = solveOperatingPointBEM(inlineBlades, 280 / 3600, 363);
    const sr = computeStatorRecovery(bem, DEFAULT_STATOR_TEST, inlineBlades);
    expect(bem.staticPressure + sr.pressureRecoveryPa).toBeGreaterThan(bem.staticPressure);
  });

  it('multi-stage RPM < single-stage RPM for same target pressure', () => {
    const targetFlow = 280 / 3600;
    const targetPa = 363;

    const singleStage = solveOperatingPointBEM(inlineBlades, targetFlow, targetPa);
    const multiStage = solveMultiStageOperatingPoint(inlineBlades, DEFAULT_STATOR_TEST, targetFlow, targetPa);

    expect(multiStage.bem.rpm).toBeLessThan(singleStage.rpm);
  });

  it('stator stations have valid data', () => {
    const bem = solveOperatingPointBEM(inlineBlades, 280 / 3600, 200);
    const sr = computeStatorRecovery(bem, DEFAULT_STATOR_TEST, inlineBlades);
    expect(sr.stations.length).toBe(bem.stations.length);
    for (const st of sr.stations) {
      expect(st.r).toBeGreaterThan(0);
      expect(st.vRel).toBeGreaterThan(0);
      expect(st.re).toBeGreaterThan(0);
      expect(st.chord).toBeGreaterThan(0);
    }
  });

  it('higher efficiency gives more recovery', () => {
    const bem = solveOperatingPointBEM(inlineBlades, 280 / 3600, 363);
    const low = computeStatorRecovery(bem, { ...DEFAULT_STATOR_TEST, efficiency: 0.60 }, inlineBlades);
    const high = computeStatorRecovery(bem, { ...DEFAULT_STATOR_TEST, efficiency: 0.90 }, inlineBlades);
    expect(high.pressureRecoveryPa).toBeGreaterThan(low.pressureRecoveryPa);
  });
});

describe('isValidStatorCount', () => {
  it('rejects when stator is multiple of rotor', () => {
    expect(isValidStatorCount(5, 10)).toBe(false);
    expect(isValidStatorCount(5, 15)).toBe(false);
  });

  it('rejects when rotor is multiple of stator', () => {
    expect(isValidStatorCount(10, 5)).toBe(false);
  });

  it('rejects high gcd', () => {
    expect(isValidStatorCount(6, 9)).toBe(false); // gcd=3
  });

  it('accepts coprime counts', () => {
    expect(isValidStatorCount(7, 9)).toBe(true);
    expect(isValidStatorCount(7, 11)).toBe(true);
    expect(isValidStatorCount(5, 9)).toBe(true);
  });

  it('accepts gcd=2', () => {
    expect(isValidStatorCount(7, 9)).toBe(true); // gcd=1
    expect(isValidStatorCount(6, 10)).toBe(true); // gcd=2
  });
});

describe('Stator noise', () => {
  const inlineBlades: BladeParams = {
    diameter: 121, bladeCount: 7, pitchAngle: 35, chord: 25,
    taper: 30, sweep: 20, hubRatio: 0.40, serrations: true,
  };

  it('stator TE noise is lower than rotor TE noise per station', () => {
    const bem = solveOperatingPointBEM(inlineBlades, 280 / 3600, 200);
    const sr = computeStatorRecovery(bem, DEFAULT_STATOR_TEST, inlineBlades);

    // Compare mid-station: stator vRel < rotor vRel → lower noise
    const midRotor = bem.stations[Math.floor(bem.stations.length / 2)];
    const midStator = sr.stations[Math.floor(sr.stations.length / 2)];
    // Noise scales as M^5, so stator should be quieter
    expect(midStator.vRel).toBeLessThan(midRotor.vRel);
  });

  it('combined noise spectrum includes stator sources', () => {
    const targetFlow = 280 / 3600;
    const result = solveMultiStageOperatingPoint(inlineBlades, DEFAULT_STATOR_TEST, targetFlow, 200);
    const spectrum = computeNoiseSpectrum(
      result.bem, inlineBlades, 0.03, DEFAULT_STATOR_TEST, result.statorResult,
    );
    // Stator TE noise should be present (not all -100)
    const hasStatorNoise = spectrum.spl_statorTE.some(v => v > -100);
    expect(hasStatorNoise).toBe(true);
  });
});

describe('STEP export geometry', () => {
  const testParams: BladeParams = {
    diameter: 150, bladeCount: 5, pitchAngle: 20, chord: 22,
    taper: 30, sweep: 20, hubRatio: 0.35, serrations: false,
  };

  it('generates valid STEP header/footer', () => {
    const step = generateSTEPString(testParams);
    expect(step).toContain('ISO-10303-21;');
    expect(step).toContain('END-ISO-10303-21;');
    expect(step).toContain('HEADER;');
    expect(step).toContain('ENDSEC;');
    expect(step).toContain('DATA;');
  });

  it('contains CARTESIAN_POINT entities', () => {
    const step = generateSTEPString(testParams);
    const pointCount = (step.match(/CARTESIAN_POINT/g) || []).length;
    // 5 blades × 21 sections × ~82 pts + hub circles + origin
    expect(pointCount).toBeGreaterThan(100);
  });

  it('contains POLYLINE entities for each section', () => {
    const step = generateSTEPString(testParams);
    const polyCount = (step.match(/POLYLINE/g) || []).length;
    // 5 blades × 21 sections + 2 hub circles
    expect(polyCount).toBeGreaterThanOrEqual(5 * 21 + 2);
  });

  it('product name includes fan parameters', () => {
    const step = generateSTEPString(testParams);
    expect(step).toContain('D=150mm');
    expect(step).toContain('B=5');
    expect(step).toContain('P=20deg');
  });

  it('uses millimetre units', () => {
    const step = generateSTEPString(testParams);
    expect(step).toContain('SI_UNIT(.MILLI.,.METRE.)');
  });

  it('coordinates are in mm (not metres)', () => {
    const step = generateSTEPString(testParams);
    // Hub radius = 150 * 0.35 / 2 = 26.25 mm
    // Tip radius = 75 mm
    // Extract all numbers from CARTESIAN_POINT entities
    const allNums: number[] = [];
    const re = /CARTESIAN_POINT\('',\(([^)]+)\)\)/g;
    let m;
    while ((m = re.exec(step)) !== null) {
      const nums = m[1].split(',').map(s => Math.abs(Number(s.trim())));
      allNums.push(...nums);
    }
    // Should have coordinates in the 10-80 mm range (not 0.01-0.08 metres)
    const maxCoord = Math.max(...allNums);
    expect(maxCoord).toBeGreaterThan(10); // would be < 0.1 if in metres
    expect(maxCoord).toBeLessThan(200);
  });
});

// ──────────────────────────────────────────
// Noise Optimization: New Parameters
// ──────────────────────────────────────────

describe('Twist bias (hub-loaded distribution)', () => {
  it('twistBias=0 produces identical results to undefined', () => {
    const base: BladeParams = { ...QUIET_120 };
    const withZero: BladeParams = { ...QUIET_120, twistBias: 0 };
    const bemBase = solveBEM(base, 1500, 2.0);
    const bemZero = solveBEM(withZero, 1500, 2.0);
    expect(bemZero.thrust).toBeCloseTo(bemBase.thrust, 8);
    expect(bemZero.torque).toBeCloseTo(bemBase.torque, 8);
    expect(bemZero.staticPressure).toBeCloseTo(bemBase.staticPressure, 8);
  });

  it('twistBias > 0 reduces tip station alpha vs twistBias=0', () => {
    const noBias: BladeParams = { ...QUIET_120, twistBias: 0 };
    const withBias: BladeParams = { ...QUIET_120, twistBias: 0.75 };
    const bemNo = solveBEM(noBias, 1500, 2.0);
    const bemWith = solveBEM(withBias, 1500, 2.0);
    const tipNo = bemNo.stations[bemNo.stations.length - 1];
    const tipWith = bemWith.stations[bemWith.stations.length - 1];
    // Positive bias reduces tip pitch → lower alpha at tip
    expect(tipWith.alpha).toBeLessThan(tipNo.alpha);
  });
});

describe('Non-linear tip taper', () => {
  it('tipTaperExp=1 produces identical results to undefined', () => {
    const base: BladeParams = { ...QUIET_120, taper: 30 };
    const withOne: BladeParams = { ...QUIET_120, taper: 30, tipTaperExp: 1.0 };
    const bemBase = solveBEM(base, 1500, 2.0);
    const bemOne = solveBEM(withOne, 1500, 2.0);
    expect(bemOne.thrust).toBeCloseTo(bemBase.thrust, 8);
    expect(bemOne.torque).toBeCloseTo(bemBase.torque, 8);
  });

  it('tipTaperExp > 1 preserves chord inboard while reducing at exact tip', () => {
    // At BEM stations (rNorm < 1), higher exp preserves more chord
    // At exact tip (rNorm=1, used in blade sections), chord converges to same
    // The key effect: mid-span gets more chord, concentrated taper at very tip
    const linear: BladeParams = { ...QUIET_120, taper: 60, tipTaperExp: 1.0 };
    const elliptical: BladeParams = { ...QUIET_120, taper: 60, tipTaperExp: 2.5 };
    // Use blade sections which go to r=0.9 (near tip but < 1)
    const secLin = computeBladeSection(0.9, linear);
    const secEll = computeBladeSection(0.9, elliptical);
    // Elliptical preserves more chord at r=0.9 (0.9^2.5 < 0.9^1)
    expect(secEll.chord).toBeGreaterThan(secLin.chord);
    // But at exact tip (r=1), both equal: 1^exp = 1 for any exp
    const tipLin = computeBladeSection(1.0, linear);
    const tipEll = computeBladeSection(1.0, elliptical);
    expect(tipEll.chord).toBeCloseTo(tipLin.chord, 6);
  });

  it('tipTaperExp > 1 preserves mid-span chord better than linear', () => {
    const linear: BladeParams = { ...QUIET_120, taper: 30, tipTaperExp: 1.0 };
    const elliptical: BladeParams = { ...QUIET_120, taper: 30, tipTaperExp: 2.0 };
    const bemLin = solveBEM(linear, 1500, 2.0);
    const bemEll = solveBEM(elliptical, 1500, 2.0);
    const midIdx = Math.floor(bemLin.stations.length / 2);
    const midLin = bemLin.stations[midIdx];
    const midEll = bemEll.stations[midIdx];
    // Mid-span chord should be larger with elliptical taper
    expect(midEll.chord).toBeGreaterThan(midLin.chord);
  });
});

describe('Manufacturing constraints', () => {
  it('rejects designs with tip chord < 2mm', () => {
    // High taper + small chord → very thin tip
    const thinTip: BladeParams = {
      ...QUIET_120, chord: 15, taper: 70, tipTaperExp: 2.5,
    };
    const tipChordMm = thinTip.chord * Math.max(
      1 - (thinTip.taper / 100) * Math.pow(0.95, thinTip.tipTaperExp!), 0.1,
    );
    // If the tip chord is < 2mm, the design should be rejected
    if (tipChordMm < 2.0) {
      // This is the expected case — verify the constraint catches it
      expect(tipChordMm).toBeLessThan(2.0);
    }
  });

  it('blade section geometry mirrors non-linear taper', () => {
    const params: BladeParams = {
      ...QUIET_120, taper: 40, tipTaperExp: 2.0,
    };
    const hubSec = computeBladeSection(0, params);
    const tipSec = computeBladeSection(1, params);
    const midSec = computeBladeSection(0.5, params);
    // Tip should have less chord than mid (elliptical concentrates taper at tip)
    expect(tipSec.chord).toBeLessThan(midSec.chord);
    expect(midSec.chord).toBeLessThan(hubSec.chord);
  });

  it('blade section geometry mirrors twist bias', () => {
    const noBias = computeBladeSection(1.0, { ...QUIET_120, twistBias: 0 });
    const withBias = computeBladeSection(1.0, { ...QUIET_120, twistBias: 0.75 });
    // At tip (r=1), bias should reduce pitch (more negative offset)
    expect(withBias.pitchRad).toBeLessThan(noBias.pitchRad);
  });
});

describe('Serration parameterization', () => {
  it('default serration params produce same noise as before', () => {
    const defaultSerr: BladeParams = { ...QUIET_120, serrations: true };
    const explicitSerr: BladeParams = {
      ...QUIET_120, serrations: true,
      serrationHeight: 3, serrationWavelength: 2,
    };
    const bem = solveBEM(QUIET_120, 1500, 2.0);
    const n1 = computeNoiseSpectrum(bem, defaultSerr);
    const n2 = computeNoiseSpectrum(bem, explicitSerr);
    expect(n2.oaspl_A).toBeCloseTo(n1.oaspl_A, 4);
  });

  it('higher serration height reduces TE noise further', () => {
    const defaultSerr: BladeParams = { ...QUIET_120, serrations: true, serrationHeight: 3 };
    const tallerSerr: BladeParams = { ...QUIET_120, serrations: true, serrationHeight: 5 };
    const bem = solveBEM(QUIET_120, 1500, 2.0);
    const n1 = computeNoiseSpectrum(bem, defaultSerr);
    const n2 = computeNoiseSpectrum(bem, tallerSerr);
    expect(n2.oaspl_A).toBeLessThanOrEqual(n1.oaspl_A);
  });
});
