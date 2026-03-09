#!/usr/bin/env python3
"""
Generate NACA 4412 polars at multiple Re numbers using Xfoil 6.97.
Ncrit=5 (appropriate for fan applications with moderate turbulence).

Parses converged output from stdout since PACC crashes in polwrit_.
"""

import subprocess
import re
import json
import os

XFOIL = "/usr/local/bin/xfoil"
OUTDIR = os.path.dirname(os.path.abspath(__file__))

RE_LIST = [10000, 20000, 30000, 50000, 75000, 100000, 150000, 200000, 300000, 500000]
ALPHA_UP = [a / 2 for a in range(0, 61)]     # 0 to 30 step 0.5
ALPHA_DOWN = [a / 2 for a in range(-1, -11, -1)]  # -0.5 to -5 step -0.5


def run_xfoil(re_num, alphas):
    """Run xfoil for a list of alpha values and return converged data."""
    alfa_cmds = "\n".join(f"ALFA {a:.1f}" for a in alphas)

    input_text = f"""PLOP
G

NACA 4412
PANE
OPER
VISC {re_num}
VPAR
N 5

ITER 200
{alfa_cmds}

QUIT
"""

    result = subprocess.run(
        [XFOIL],
        input=input_text,
        capture_output=True,
        text=True,
        timeout=180,
    )

    return result.stdout + result.stderr


def parse_output(raw):
    """Parse xfoil output to extract converged Cl, Cd, Cm for each alpha."""
    data = {}
    lines = raw.split('\n')

    current_alpha = None
    current_cl = None

    for line in lines:
        line = line.strip()

        # Match: a = XX.XXX      CL = X.XXXX
        m = re.match(r'a\s*=\s*([\d.-]+)\s+CL\s*=\s*([\d.-]+)', line)
        if m:
            current_alpha = float(m.group(1))
            current_cl = float(m.group(2))

        # Match: Cm = X.XXXX     CD = X.XXXXX   =>   CDf = X.XXXXX    CDp = X.XXXXX
        m2 = re.match(r'Cm\s*=\s*([\d.-]+)\s+CD\s*=\s*([\d.-]+)\s+=>\s+CDf\s*=\s*([\d.-]+)\s+CDp\s*=\s*([\d.-]+)', line)
        if m2 and current_alpha is not None:
            cm = float(m2.group(1))
            cd = float(m2.group(2))
            cdf = float(m2.group(3))
            cdp = float(m2.group(4))
            # Store (overwrite to keep last converged iteration)
            data[current_alpha] = {
                'cl': current_cl,
                'cd': cd,
                'cm': cm,
                'cdf': cdf,
                'cdp': cdp,
            }

    return data


def main():
    all_polars = {}

    for re_num in RE_LIST:
        print(f"Re = {re_num:>7d} ... ", end="", flush=True)

        # Run positive alphas (from 0 up)
        raw_up = run_xfoil(re_num, ALPHA_UP)
        data_up = parse_output(raw_up)

        # Run negative alphas (from 0 down, for convergence)
        raw_down = run_xfoil(re_num, ALPHA_DOWN)
        data_down = parse_output(raw_down)

        # Merge (up takes priority for alpha=0)
        merged = {**data_down, **data_up}

        # Check for unconverged points
        converged_alphas = sorted(merged.keys())
        print(f"{len(converged_alphas)} points "
              f"[{min(converged_alphas):.1f}° to {max(converged_alphas):.1f}°]")

        all_polars[str(re_num)] = {
            'alphas': converged_alphas,
            'cl': [merged[a]['cl'] for a in converged_alphas],
            'cd': [merged[a]['cd'] for a in converged_alphas],
            'cm': [merged[a]['cm'] for a in converged_alphas],
        }

    # Write JSON for import into TypeScript
    outpath = os.path.join(OUTDIR, "naca4412_xfoil.json")
    with open(outpath, 'w') as f:
        json.dump(all_polars, f, indent=2)

    print(f"\nWritten to {outpath}")

    # Also write a summary CSV for quick inspection
    csvpath = os.path.join(OUTDIR, "naca4412_xfoil_summary.csv")
    with open(csvpath, 'w') as f:
        f.write("Re,alpha_min,alpha_max,n_points,cl_max,cl_at_0,cd_min\n")
        for re_num in RE_LIST:
            d = all_polars[str(re_num)]
            cl_max = max(d['cl'])
            # Find cl at alpha=0
            try:
                idx0 = d['alphas'].index(0.0)
                cl_0 = d['cl'][idx0]
            except ValueError:
                cl_0 = float('nan')
            cd_min = min(d['cd'])
            f.write(f"{re_num},{min(d['alphas']):.1f},{max(d['alphas']):.1f},"
                    f"{len(d['alphas'])},{cl_max:.4f},{cl_0:.4f},{cd_min:.6f}\n")

    print(f"Summary: {csvpath}")


if __name__ == "__main__":
    main()
