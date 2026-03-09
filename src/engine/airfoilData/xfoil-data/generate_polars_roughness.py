#!/usr/bin/env python3
"""
Generate NACA 4412 polars with forced transition at various x/c locations,
simulating different surface finishes (3D printing, injection molding, etc.).

Uses Xfoil 6.97 with forced transition via XTRIP command.

Surface finish classes:
  - clean:         free transition, Ncrit=5 (existing data)
  - injection_mold: forced transition at x/c = 0.30 (smooth plastic)
  - fdm_fine:      forced transition at x/c = 0.10 (fine FDM, 50μm layers)
  - fdm_coarse:    forced transition at x/c = 0.03 (coarse FDM, 200μm layers)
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

ROUGHNESS_CLASSES = [
    ("injection_mold", 0.30, 0.30),   # (name, x/c_top, x/c_bottom)
    ("fdm_fine",       0.10, 0.10),
    ("fdm_coarse",     0.03, 0.03),
]


def run_xfoil(re_num, alphas, xtr_top=None, xtr_bot=None):
    """Run xfoil for a list of alpha values with optional forced transition."""
    alfa_cmds = "\n".join(f"ALFA {a:.1f}" for a in alphas)

    # Build VPAR commands (XTR must be inside VPAR submenu)
    xtr_line = ""
    if xtr_top is not None and xtr_bot is not None:
        xtr_line = f"XTR {xtr_top} {xtr_bot}\n"

    input_text = f"""PLOP
G

NACA 4412
PANE
OPER
VISC {re_num}
VPAR
N 5
{xtr_line}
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
    """Parse xfoil output to extract converged Cl, Cd for each alpha."""
    data = {}
    lines = raw.split('\n')

    current_alpha = None
    current_cl = None

    for line in lines:
        line = line.strip()

        m = re.match(r'a\s*=\s*([\d.-]+)\s+CL\s*=\s*([\d.-]+)', line)
        if m:
            current_alpha = float(m.group(1))
            current_cl = float(m.group(2))

        m2 = re.match(
            r'Cm\s*=\s*([\d.-]+)\s+CD\s*=\s*([\d.-]+)\s+=>\s+CDf\s*=\s*([\d.-]+)\s+CDp\s*=\s*([\d.-]+)',
            line
        )
        if m2 and current_alpha is not None:
            cd = float(m2.group(2))
            data[current_alpha] = {
                'cl': current_cl,
                'cd': cd,
            }

    return data


def main():
    for class_name, xtr_top, xtr_bot in ROUGHNESS_CLASSES:
        print(f"\n=== {class_name} (xtr={xtr_top}/{xtr_bot}) ===")
        all_polars = {}

        for re_num in RE_LIST:
            print(f"  Re = {re_num:>7d} ... ", end="", flush=True)

            raw_up = run_xfoil(re_num, ALPHA_UP, xtr_top, xtr_bot)
            data_up = parse_output(raw_up)

            raw_down = run_xfoil(re_num, ALPHA_DOWN, xtr_top, xtr_bot)
            data_down = parse_output(raw_down)

            merged = {**data_down, **data_up}
            converged_alphas = sorted(merged.keys())

            if converged_alphas:
                print(f"{len(converged_alphas)} points "
                      f"[{min(converged_alphas):.1f}° to {max(converged_alphas):.1f}°]")
            else:
                print("NO CONVERGENCE")

            all_polars[str(re_num)] = {
                'alphas': converged_alphas,
                'cl': [merged[a]['cl'] for a in converged_alphas],
                'cd': [merged[a]['cd'] for a in converged_alphas],
            }

        outpath = os.path.join(OUTDIR, f"naca4412_xfoil_{class_name}.json")
        with open(outpath, 'w') as f:
            json.dump(all_polars, f, indent=2)

        print(f"Written to {outpath}")


if __name__ == "__main__":
    main()
