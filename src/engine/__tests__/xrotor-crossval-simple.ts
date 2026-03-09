/**
 * XROTOR cross-validation — low-solidity test case.
 */
import { spawnSync } from 'child_process';
import { writeFileSync } from 'fs';
import { solveBEM } from '../bem';
import { BladeParams } from '../../types';

const LOW_SOL: BladeParams = {
  diameter: 200, bladeCount: 3, pitchAngle: 20, chord: 15,
  taper: 30, sweep: 0, hubRatio: 0.30, serrations: false,
};

function generateProp(blades: BladeParams, rpm: number, vAxial: number): string {
  const diamM = blades.diameter / 1000;
  const tipR = diamM / 2;
  const hubR = tipR * blades.hubRatio;
  const omega = (rpm * 2 * Math.PI) / 60;
  const advance = vAxial / (omega * tipR);
  const span = tipR - hubR;
  const N = 15;

  const lines: string[] = [
    'XROTOR VERSION:  7.55',
    'Low-solidity cross-validation',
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
    `!   II Nblds`,
    `    ${N}     ${blades.bladeCount}`,
    '!         r/R          C/R     Beta0deg         Ubody',
  ];

  for (let i = 0; i < N; i++) {
    const rNorm = (i + 0.5) / N;
    const rAbs = hubR + rNorm * span;
    const taperFactor = 1 - (blades.taper / 100) * rNorm;
    const chordM = (blades.chord / 1000) * Math.max(taperFactor, 0.1);
    const r75 = hubR + 0.75 * span;
    const phi75 = Math.atan2(vAxial, omega * r75);
    const phiHere = Math.atan2(vAxial, omega * rAbs);
    const pitchRef = (blades.pitchAngle * Math.PI) / 180;
    const beta = pitchRef + (phiHere - phi75);
    lines.push(`  ${(rAbs / tipR).toFixed(5)}      ${(chordM / tipR).toFixed(5)}       ${(beta * 180 / Math.PI).toFixed(3)}      0.00000E+00`);
  }

  return lines.join('\n') + '\n';
}

// Test cases
const cases = [
  { blades: LOW_SOL, rpm: 1500, vAxial: 3.0, name: '3-blade 200mm @ 1500 RPM' },
  { blades: LOW_SOL, rpm: 2000, vAxial: 3.0, name: '3-blade 200mm @ 2000 RPM' },
  { blades: LOW_SOL, rpm: 2500, vAxial: 3.0, name: '3-blade 200mm @ 2500 RPM' },
];

console.log('=== XROTOR Cross-Validation (Low Solidity) ===\n');

for (const tc of cases) {
  console.log(`--- ${tc.name} ---`);

  // Our BEM
  const bem = solveBEM(tc.blades, tc.rpm, tc.vAxial);
  console.log(`  BEM: T=${bem.thrust.toFixed(4)} N  P=${bem.power.toFixed(4)} W  η=${bem.efficiency.toFixed(4)}`);

  // Generate XROTOR input
  const propFile = generateProp(tc.blades, tc.rpm, tc.vAxial);
  const propPath = `/tmp/xrotor_crossval_${tc.rpm}.prop`;
  writeFileSync(propPath, propFile);

  // Run XROTOR
  const xrInput = `LOAD ${propPath}\n\nOPER\nRPM ${tc.rpm}\n\nQUIT\n`;
  const result = spawnSync('xrotor', [], { input: xrInput, encoding: 'utf-8', timeout: 15000 });
  const output = (result.stdout || '') + (result.stderr || '');

  // Parse last Tc/Pc line
  const tcMatches = [...output.matchAll(/Tc:\s+([\d.eE+-]+)\s+Pc:\s+([\d.eE+-]+)\s+adv:\s+([\d.eE+-]+)/g)];
  const lastMatch = tcMatches[tcMatches.length - 1];

  if (lastMatch) {
    const Tc = parseFloat(lastMatch[1]);
    const Pc = parseFloat(lastMatch[2]);
    const n = tc.rpm / 60;
    const D = tc.blades.diameter / 1000;
    const rho = 1.225;
    const thrust = Tc * rho * n * n * D * D * D * D;
    const power = Pc * rho * n * n * n * D * D * D * D * D;
    console.log(`  XR:  T=${thrust.toFixed(4)} N  P=${power.toFixed(4)} W  Tc=${Tc.toFixed(5)}  Pc=${Pc.toFixed(5)}`);

    if (thrust > 0) {
      const thrustErr = ((bem.thrust - thrust) / thrust * 100).toFixed(1);
      const powerErr = power > 0 ? ((bem.power - power) / power * 100).toFixed(1) : 'N/A';
      console.log(`  Err: Thrust=${thrustErr}%  Power=${powerErr}%`);
    }
  } else {
    console.log('  XR: Failed to parse');
  }

  const converged = !output.includes('Iteration limit exceeded');
  console.log(`  Converged: ${converged}`);
  console.log();
}
