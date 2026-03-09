/**
 * XROTOR cross-validation for the BEM solver.
 *
 * Creates XROTOR input files from our blade parameters, runs XROTOR,
 * and compares thrust, torque, and efficiency against our BEM output.
 *
 * This is Phase 2 of the research-grade upgrade: proving the BEM
 * solver produces correct results by comparison with an independent
 * reference implementation (Mark Drela's XROTOR 7.55).
 */

import { execSync } from 'child_process';
import { writeFileSync, readFileSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { solveBEM, BEMResult } from '../bem';
import { BladeParams } from '../../types';

// NACA 4412 airfoil parameters for XROTOR
// XROTOR uses a simpler aero model: CL = CLα·(α - α₀), with CD parabolic
const AERO_4412 = {
  a0deg: -4.0,       // zero-lift alpha (deg)
  dCLdA: 5.8,        // lift curve slope (per radian) — slightly below 2π for viscous
  CLmax: 1.3,        // max lift coefficient
  CLmin: -0.5,       // min lift coefficient
  dCLdAstall: 0.1,   // post-stall lift slope
  dCLstall: 0.1,     // delta-CL for stall transition
  Cmconst: -0.1,     // moment coefficient
  Mcrit: 0.7,        // critical Mach
  CDmin: 0.012,      // minimum drag
  CLCDmin: 0.4,      // CL at minimum drag
  dCDdCL2: 0.008,    // drag polar curvature
  REref: 100000,     // reference Re
  REexp: -0.4,       // Re exponent for drag
};

interface XROTORResult {
  thrust: number;     // N
  torque: number;     // N·m
  power: number;      // W
  efficiency: number;
  rpm: number;
}

/**
 * Generate XROTOR .prop input file for a given blade configuration.
 */
function generateXROTORInput(
  blades: BladeParams,
  rpm: number,
  vAxial: number,
): string {
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const omega = (rpm * 2 * Math.PI) / 60;
  const advance = vAxial / (omega * tipR);

  // Standard atmosphere at sea level
  const rho = 1.225;
  const vSound = 343;
  const mu = 1.789e-5; // dynamic viscosity

  const numStations = 15;
  const lines: string[] = [];

  lines.push(`XROTOR VERSION:  7.55`);
  lines.push(`BEM Cross-validation fan`);
  lines.push(`!         Rho          Vso          Rmu           Alt`);
  lines.push(`   ${rho.toFixed(4)}       ${vSound.toFixed(1)}      ${mu.toExponential(5)}   0.0`);
  lines.push(`!         Rad          Vel          Adv          Rake`);
  lines.push(`  ${tipR.toFixed(5)}       ${vAxial.toFixed(4)}      ${advance.toFixed(5)}      0.00000E+00`);
  lines.push(`!         XI0          XIW`);
  lines.push(`  ${(hubR / tipR).toFixed(5)}      0.00000E+00`);

  // Aero section
  lines.push(`!  Naero`);
  lines.push(`     1`);
  lines.push(`!   Xisection`);
  lines.push(`  0.00000E+00`);
  lines.push(`!       A0deg        dCLdA        CLmax         CLmin`);
  lines.push(`  ${AERO_4412.a0deg.toFixed(4)}       ${AERO_4412.dCLdA.toFixed(4)}       ${AERO_4412.CLmax.toFixed(4)}     ${AERO_4412.CLmin.toFixed(5)}`);
  lines.push(`!  dCLdAstall     dCLstall      Cmconst         Mcrit`);
  lines.push(`  ${AERO_4412.dCLdAstall.toFixed(5)}      ${AERO_4412.dCLstall.toFixed(5)}     ${AERO_4412.Cmconst.toFixed(5)}      ${AERO_4412.Mcrit.toFixed(5)}`);
  lines.push(`!       CDmin      CLCDmin     dCDdCL^2`);
  lines.push(`  ${AERO_4412.CDmin.toExponential(5)}  ${AERO_4412.CLCDmin.toFixed(5)}      ${AERO_4412.dCDdCL2.toExponential(5)}`);
  lines.push(`!       REref        REexp`);
  lines.push(`  ${AERO_4412.REref.toExponential(5)} ${AERO_4412.REexp.toFixed(5)}`);

  // Flags
  lines.push(`!LVDuct  LDuct   LWind`);
  lines.push(`  F       F       F`);

  // Blade geometry
  lines.push(`!   II Nblds`);
  lines.push(`    ${numStations}     ${blades.bladeCount}`);
  lines.push(`!         r/R          C/R     Beta0deg         Ubody`);

  const span = tipR - hubR;
  for (let i = 0; i < numStations; i++) {
    const rNorm = (i + 0.5) / numStations;
    const rAbs = hubR + rNorm * span;
    const rR = rAbs / tipR;

    // Chord
    const taperFactor = 1 - (blades.taper / 100) * rNorm;
    const chordM = (blades.chord / 1000) * Math.max(taperFactor, 0.1);
    const cR = chordM / tipR;

    // Blade angle (free-vortex twist)
    const r75 = hubR + 0.75 * span;
    const phi75 = Math.atan2(vAxial, omega * r75);
    const phiHere = Math.atan2(vAxial, omega * rAbs);
    const pitchRef = (blades.pitchAngle * Math.PI) / 180;
    const beta = pitchRef + (phiHere - phi75);
    const betaDeg = (beta * 180) / Math.PI;

    lines.push(`  ${rR.toFixed(5)}      ${cR.toFixed(5)}       ${betaDeg.toFixed(3)}      0.00000E+00`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Run XROTOR on an input file and parse the operating point output.
 */
function runXROTOR(propFile: string, rpm: number): XROTORResult | null {
  const tmpProp = join(tmpdir(), `xrotor_crossval_${Date.now()}.prop`);

  try {
    writeFileSync(tmpProp, propFile);

    // XROTOR commands: load prop file, set RPM, calculate operating point
    const xrotorInput = `PLOP\nG\n\nLOAD ${tmpProp}\nOPER\nRPM ${rpm}\nCALC\n\nQUIT\n`;

    const output = execSync(`echo '${xrotorInput}' | timeout 10 xrotor 2>&1`, {
      encoding: 'utf-8',
      timeout: 15000,
    });

    // Parse XROTOR output for thrust, power, efficiency
    return parseXROTOROutput(output, rpm);
  } catch (e) {
    console.error('XROTOR execution failed:', (e as Error).message);
    return null;
  } finally {
    try { unlinkSync(tmpProp); } catch {}
  }
}

function parseXROTOROutput(output: string, rpm: number): XROTORResult | null {
  // XROTOR outputs lines like:
  //  Thrust(N) = XXX   Torque(N-m) = XXX   Power(W) = XXX
  // Or in the OPER display format

  const thrustMatch = output.match(/Thrust\(N\)\s*=\s*([\d.eE+-]+)/i);
  const torqueMatch = output.match(/Torque\(N-m\)\s*=\s*([\d.eE+-]+)/i);
  const powerMatch = output.match(/Power\((?:kW|W)\)\s*=\s*([\d.eE+-]+)/i);
  const effMatch = output.match(/Efficiency\s*=\s*([\d.eE+-]+)/i);

  if (!thrustMatch) {
    // Try alternate format
    const lines = output.split('\n');
    for (const line of lines) {
      if (line.includes('Thr') || line.includes('Pwr') || line.includes('eff')) {
        console.log('XROTOR line:', line.trim());
      }
    }
    return null;
  }

  return {
    thrust: parseFloat(thrustMatch[1]),
    torque: torqueMatch ? parseFloat(torqueMatch[1]) : 0,
    power: powerMatch ? parseFloat(powerMatch[1]) : 0,
    efficiency: effMatch ? parseFloat(effMatch[1]) : 0,
    rpm,
  };
}

// ────────────────────────────────────
// Main cross-validation
// ────────────────────────────────────

const QUIET_120: BladeParams = {
  diameter: 120, bladeCount: 7, pitchAngle: 15, chord: 18,
  taper: 30, sweep: 15, hubRatio: 0.35, serrations: false,
};

const NOCTUA_A12: BladeParams = {
  diameter: 120, bladeCount: 9, pitchAngle: 25, chord: 18,
  taper: 30, sweep: 15, hubRatio: 0.38, serrations: false,
};

// Run cross-validation
console.log('=== XROTOR Cross-Validation ===\n');

const tests = [
  { name: 'NOCTUA_A12 @ 2000 RPM', blades: NOCTUA_A12, rpm: 2000, vAxial: 3.0 },
  { name: 'QUIET_120 @ 1500 RPM',  blades: QUIET_120,  rpm: 1500, vAxial: 2.0 },
  { name: 'QUIET_120 @ 2000 RPM',  blades: QUIET_120,  rpm: 2000, vAxial: 2.0 },
];

for (const test of tests) {
  console.log(`--- ${test.name} ---`);

  // Our BEM
  const bem = solveBEM(test.blades, test.rpm, test.vAxial);
  console.log(`  BEM:    Thrust=${bem.thrust.toFixed(4)} N  Power=${bem.power.toFixed(4)} W  η=${bem.efficiency.toFixed(4)}`);

  // XROTOR
  const propInput = generateXROTORInput(test.blades, test.rpm, test.vAxial);
  const xrResult = runXROTOR(propInput, test.rpm);
  if (xrResult) {
    console.log(`  XROTOR: Thrust=${xrResult.thrust.toFixed(4)} N  Power=${xrResult.power.toFixed(4)} W  η=${xrResult.efficiency.toFixed(4)}`);
    const thrustErr = Math.abs(bem.thrust - xrResult.thrust) / Math.max(xrResult.thrust, 0.001) * 100;
    console.log(`  Error:  Thrust=${thrustErr.toFixed(1)}%`);
  } else {
    console.log('  XROTOR: Failed to parse output');

    // Still write the prop file for manual inspection
    const debugFile = join(tmpdir(), `xrotor_debug_${test.name.replace(/\s/g, '_')}.prop`);
    writeFileSync(debugFile, propInput);
    console.log(`  Debug file: ${debugFile}`);
  }
  console.log();
}
