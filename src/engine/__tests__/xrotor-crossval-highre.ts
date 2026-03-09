/**
 * XROTOR cross-validation — high-Re, algorithm-isolation test.
 *
 * Strategy:
 *   1. Run BEM with XROTOR's linear airfoil model → isolates algorithm
 *   2. Run BEM with Xfoil polars → shows airfoil model impact
 *   3. Run XROTOR → reference
 *   4. Compare BEM+Linear vs XROTOR (same airfoil → pure BEM validation)
 *   5. Compare BEM+Xfoil vs XROTOR (shows expected airfoil difference)
 *
 * Parse thrust/power directly from XROTOR output (not Tc/Pc which use
 * a different coefficient definition).
 */

import { spawnSync } from 'child_process';
import { writeFileSync } from 'fs';
import { BladeParams } from '../../types';
import { interpolatePolar } from '../airfoilData/index';
import { NACA4412 } from '../airfoilData/naca4412';

const RHO = 1.225;
const NU = 1.5e-5;

// ── XROTOR's linear airfoil model ──
const XR = { a0: -4.0, dCLdA: 5.8, CLmax: 1.3, CLmin: -0.5, CDmin: 0.012, CLCDmin: 0.4, dCDdCL2: 0.008 };

function xrotorCl(alphaDeg: number): number {
  const cl = XR.dCLdA * (alphaDeg - XR.a0) * Math.PI / 180;
  return Math.max(XR.CLmin, Math.min(XR.CLmax, cl));
}
function xrotorCd(cl: number, re?: number): number {
  let cd = XR.CDmin + XR.dCDdCL2 * (cl - XR.CLCDmin) ** 2;
  // XROTOR applies Re-dependent drag scaling: Cd × (Re/REref)^REexp
  if (re && re > 0) {
    cd *= Math.pow(re / 100000, -0.4);
  }
  return cd;
}

type AirfoilFn = (re: number, alphaDeg: number) => { cl: number; cd: number };

const xfoilAirfoil: AirfoilFn = (re, alphaDeg) => {
  const p = interpolatePolar(NACA4412, re, alphaDeg);
  return { cl: p.cl, cd: p.cd };
};
const linearAirfoil: AirfoilFn = (re, alphaDeg) => {
  const cl = xrotorCl(alphaDeg);
  return { cl, cd: xrotorCd(cl, re) };
};

interface BEMDiagResult {
  thrust: number; power: number; efficiency: number;
  stations: { rR: number; cl: number; cd: number; alphaDeg: number; re: number; a: number }[];
}

function solveBEMWith(
  blades: BladeParams, rpm: number, vAxial: number,
  airfoilFn: AirfoilFn, numStations = 15,
): BEMDiagResult {
  const omega = (rpm * 2 * Math.PI) / 60;
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const span = tipR - hubR;
  const B = blades.bladeCount;

  const stations: BEMDiagResult['stations'] = [];
  let totalThrust = 0, totalTorque = 0;

  for (let i = 0; i < numStations; i++) {
    const rNorm = (i + 0.5) / numStations;
    const rAbs = hubR + rNorm * span;
    const dr = span / numStations;

    const taperFactor = 1 - (blades.taper / 100) * rNorm;
    const chord = (blades.chord / 1000) * Math.max(taperFactor, 0.1);

    const r75 = hubR + 0.75 * span;
    const phi75 = Math.atan2(vAxial, omega * r75);
    const phiHere = Math.atan2(vAxial, omega * rAbs);
    const beta = (blades.pitchAngle * Math.PI / 180) + (phiHere - phi75);

    const sigma = B * chord / (2 * Math.PI * rAbs);
    let a = 0, aPrime = 0;
    let cl = 0, cd = 0, alphaDeg = 0, phi = 0, re = 0, vRel = 0;

    for (let iter = 0; iter < 100; iter++) {
      const vAx = vAxial * (1 + a);
      const vTan = omega * rAbs * (1 - aPrime);
      vRel = Math.sqrt(vAx * vAx + vTan * vTan);
      phi = Math.atan2(vAx, vTan);
      alphaDeg = (beta - phi) * 180 / Math.PI;
      re = vRel * chord / NU;

      const af = airfoilFn(re, alphaDeg);
      cl = af.cl; cd = af.cd;

      const sinP = Math.sin(phi), cosP = Math.cos(phi);
      const Cn = cl * cosP, Ct = cl * sinP;

      // Prandtl loss
      let F = 1;
      if (sinP > 0.005) {
        const fT = (B / 2) * (tipR - rAbs) / (rAbs * sinP);
        const Ft = fT > 15 ? 1 : (2 / Math.PI) * Math.acos(Math.min(1, Math.exp(-fT)));
        const fH = (B / 2) * (rAbs - hubR) / (rAbs * sinP);
        const Fh = fH > 15 ? 1 : (2 / Math.PI) * Math.acos(Math.min(1, Math.exp(-fH)));
        F = Math.max(Ft * Fh, 0.01);
      }

      let aNew = 0;
      const denom = 4 * F * sinP * sinP + sigma * Cn;
      if (denom > 0) aNew = sigma * Cn / denom;
      if (aNew > 0.4) {
        const K = 4 * F * sinP * sinP / (sigma * Math.abs(Cn) + 1e-10);
        const ac = 0.4, t = K * (1 - 2 * ac) + 2;
        const disc = t * t + 4 * (K * ac * ac - 1);
        if (disc >= 0) aNew = 0.5 * (2 + K * (1 - 2 * ac) - Math.sqrt(disc));
      }

      let aPNew = Ct > 1e-10 ? sigma * Ct / (4 * F * sinP * cosP + sigma * Ct) : 0;
      aNew = Math.max(-0.5, Math.min(aNew, 0.95));
      aPNew = Math.max(-0.5, Math.min(aPNew, 0.5));

      const dA = Math.abs(aNew - a), dAP = Math.abs(aPNew - aPrime);
      a += 0.3 * (aNew - a);
      aPrime += 0.3 * (aPNew - aPrime);
      a = Math.max(-0.5, Math.min(a, 0.95));
      aPrime = Math.max(-0.5, Math.min(aPrime, 0.5));
      if (dA < 1e-5 && dAP < 1e-5) break;
    }

    const sinP = Math.sin(phi), cosP = Math.cos(phi);
    const Cn_f = cl * cosP - cd * sinP;
    const Ct_f = cl * sinP + cd * cosP;
    let F = 1;
    if (sinP > 0.005) {
      const fT = (B / 2) * (tipR - rAbs) / (rAbs * sinP);
      const Ft = fT > 15 ? 1 : (2 / Math.PI) * Math.acos(Math.min(1, Math.exp(-fT)));
      const fH = (B / 2) * (rAbs - hubR) / (rAbs * sinP);
      const Fh = fH > 15 ? 1 : (2 / Math.PI) * Math.acos(Math.min(1, Math.exp(-fH)));
      F = Math.max(Ft * Fh, 0.01);
    }
    const qc = 0.5 * RHO * vRel * vRel * chord;
    totalThrust += B * qc * Cn_f * F * dr;
    totalTorque += B * qc * Ct_f * rAbs * F * dr;
    stations.push({ rR: rAbs / tipR, cl, cd, alphaDeg, re, a });
  }

  const power = totalTorque * omega;
  const efficiency = power > 0 ? (totalThrust * vAxial) / power : 0;
  return { thrust: totalThrust, power, efficiency, stations };
}

function generateProp(blades: BladeParams, rpm: number, vAxial: number): string {
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const omega = (rpm * 2 * Math.PI) / 60;
  const advance = vAxial / (omega * tipR);
  const span = tipR - hubR;
  const N = 15;
  const lines: string[] = [
    'XROTOR VERSION:  7.55', 'High-Re cross-validation',
    '!         Rho          Vso          Rmu           Alt',
    `   1.2250       343.0      1.78900e-5   0.0`,
    '!         Rad          Vel          Adv          Rake',
    `  ${tipR.toFixed(5)}       ${vAxial.toFixed(4)}      ${advance.toFixed(5)}      0.00000E+00`,
    '!         XI0          XIW',
    `  ${(hubR / tipR).toFixed(5)}      0.00000E+00`,
    '!  Naero', '     1', '!   Xisection', '  0.00000E+00',
    '!       A0deg        dCLdA        CLmax         CLmin',
    '  -4.0000       5.8000       1.3000     -0.50000',
    '!  dCLdAstall     dCLstall      Cmconst         Mcrit',
    '  0.10000      0.10000     -0.10000      0.70000',
    '!       CDmin      CLCDmin     dCDdCL^2',
    '  1.20000e-2  0.40000      8.00000e-3',
    '!       REref        REexp',
    '  1.00000e+5 -0.40000',
    '!LVDuct  LDuct   LWind',
    '  F       F       F',
    `!   II Nblds`, `    ${N}     ${blades.bladeCount}`,
    '!         r/R          C/R     Beta0deg         Ubody',
  ];
  for (let i = 0; i < N; i++) {
    const rNorm = (i + 0.5) / N;
    const rAbs = hubR + rNorm * span;
    const chordM = (blades.chord / 1000) * Math.max(1 - (blades.taper / 100) * rNorm, 0.1);
    const r75 = hubR + 0.75 * span;
    const phi75 = Math.atan2(vAxial, omega * r75);
    const phiHere = Math.atan2(vAxial, omega * rAbs);
    const beta = (blades.pitchAngle * Math.PI / 180) + (phiHere - phi75);
    lines.push(`  ${(rAbs / tipR).toFixed(5)}      ${(chordM / tipR).toFixed(5)}       ${(beta * 180 / Math.PI).toFixed(3)}      0.00000E+00`);
  }
  return lines.join('\n') + '\n';
}

function runXROTOR(blades: BladeParams, rpm: number, vAxial: number): { thrust: number; power: number; efficiency: number } | null {
  const propFile = generateProp(blades, rpm, vAxial);
  const propPath = `/tmp/xrotor_hre_${rpm}_${blades.pitchAngle}.prop`;
  writeFileSync(propPath, propFile);

  const xrInput = `PLOP\nG\n\nLOAD ${propPath}\nOPER\nRPM ${rpm}\n\nQUIT\n`;
  const result = spawnSync('xrotor', [], { input: xrInput, encoding: 'utf-8', timeout: 15000 });
  const output = (result.stdout || '') + (result.stderr || '');

  // Parse direct thrust/power from XROTOR output
  const tMatch = output.match(/thrust\(N\)\s*:\s*([\d.eE+-]+)/i);
  const pMatch = output.match(/power\(W\)\s*:\s*([\d.eE+-]+)/i);
  const eMatch = output.match(/Efficiency\s*:\s*([\d.eE+-]+)/i);

  if (!tMatch || !pMatch) {
    // Try to find any useful output
    for (const line of output.split('\n')) {
      if (line.match(/thrust|power|fail|error|limit/i)) {
        console.log(`    XR: ${line.trim()}`);
      }
    }
    return null;
  }

  return {
    thrust: parseFloat(tMatch[1]),
    power: parseFloat(pMatch[1]),
    efficiency: eMatch ? parseFloat(eMatch[1]) : 0,
  };
}

// ── Test Cases ──
// Use moderate pitch angles to avoid deep stall
const testBlades: Array<{ name: string; blades: BladeParams; rpm: number; vAxial: number }> = [
  {
    name: '300mm, 40mm chord, pitch=15°, 3000 RPM',
    blades: { diameter: 300, bladeCount: 3, pitchAngle: 15, chord: 40, taper: 20, sweep: 0, hubRatio: 0.30, serrations: false },
    rpm: 3000, vAxial: 5.0,
  },
  {
    name: '300mm, 40mm chord, pitch=20°, 3000 RPM',
    blades: { diameter: 300, bladeCount: 3, pitchAngle: 20, chord: 40, taper: 20, sweep: 0, hubRatio: 0.30, serrations: false },
    rpm: 3000, vAxial: 5.0,
  },
  {
    name: '300mm, 40mm chord, pitch=15°, 4000 RPM',
    blades: { diameter: 300, bladeCount: 3, pitchAngle: 15, chord: 40, taper: 20, sweep: 0, hubRatio: 0.30, serrations: false },
    rpm: 4000, vAxial: 6.0,
  },
  {
    name: '200mm, 15mm chord, pitch=15°, 3000 RPM (low-sol, high-Re)',
    blades: { diameter: 200, bladeCount: 3, pitchAngle: 15, chord: 15, taper: 30, sweep: 0, hubRatio: 0.30, serrations: false },
    rpm: 3000, vAxial: 3.0,
  },
];

console.log('=== XROTOR Cross-Validation (Algorithm Isolation) ===\n');

// Airfoil model comparison table
console.log('--- Airfoil Model Agreement at Various Re ---');
console.log('  (Shows where Xfoil and XROTOR linear models converge)');
for (const alpha of [3, 5, 8]) {
  for (const re of [10000, 50000, 100000, 200000]) {
    const xf = xfoilAirfoil(re, alpha);
    const lin = linearAirfoil(re, alpha);
    const err = ((xf.cl - lin.cl) / lin.cl * 100).toFixed(1);
    console.log(`  α=${alpha}° Re=${re/1000}k: Xfoil CL=${xf.cl.toFixed(3)} Linear CL=${lin.cl.toFixed(3)} Δ=${err}%`);
  }
}
console.log();

for (const tc of testBlades) {
  console.log(`--- ${tc.name} ---`);

  const bemXf = solveBEMWith(tc.blades, tc.rpm, tc.vAxial, xfoilAirfoil);
  const bemLin = solveBEMWith(tc.blades, tc.rpm, tc.vAxial, linearAirfoil);
  const xr = runXROTOR(tc.blades, tc.rpm, tc.vAxial);

  console.log(`  BEM+Xfoil:  T=${bemXf.thrust.toFixed(3)} N  P=${bemXf.power.toFixed(2)} W  η=${bemXf.efficiency.toFixed(4)}`);
  console.log(`  BEM+Linear: T=${bemLin.thrust.toFixed(3)} N  P=${bemLin.power.toFixed(2)} W  η=${bemLin.efficiency.toFixed(4)}`);

  if (xr) {
    console.log(`  XROTOR:     T=${xr.thrust.toFixed(3)} N  P=${xr.power.toFixed(2)} W  η=${xr.efficiency.toFixed(4)}`);
    const tErrLin = ((bemLin.thrust - xr.thrust) / xr.thrust * 100).toFixed(1);
    const pErrLin = ((bemLin.power - xr.power) / xr.power * 100).toFixed(1);
    const tErrXf = ((bemXf.thrust - xr.thrust) / xr.thrust * 100).toFixed(1);
    const pErrXf = ((bemXf.power - xr.power) / xr.power * 100).toFixed(1);
    console.log(`  ΔT(BEM+Lin vs XR): ${tErrLin}%   ΔP: ${pErrLin}%  ← algorithm comparison`);
    console.log(`  ΔT(BEM+Xf  vs XR): ${tErrXf}%   ΔP: ${pErrXf}%  ← includes airfoil diff`);
  } else {
    console.log('  XROTOR: parse failed');
  }

  // Station-level comparison
  const reMin = Math.min(...bemXf.stations.map(s => s.re));
  const reMax = Math.max(...bemXf.stations.map(s => s.re));
  const aMin = Math.min(...bemXf.stations.map(s => s.alphaDeg));
  const aMax = Math.max(...bemXf.stations.map(s => s.alphaDeg));
  console.log(`  Re: ${reMin.toFixed(0)}–${reMax.toFixed(0)}  α: ${aMin.toFixed(1)}°–${aMax.toFixed(1)}°`);
  console.log();
}
