#!/usr/bin/env python3
"""
Convert Xfoil JSON polars to TypeScript source.

Post-stall handling:
- Xfoil data is reliable up to ~2° past Cl_max
- Beyond that, blend to Hoerner flat-plate model over 10° transition
- Stall alpha defined as angle where Cl first reaches Cl_max
"""

import json
import math
import os

INFILE = os.path.join(os.path.dirname(__file__), "naca4412_xfoil.json")
OUTFILE = os.path.join(os.path.dirname(__file__), "..", "naca4412.ts")

RE_LIST = [10000, 20000, 30000, 50000, 75000, 100000, 150000, 200000, 300000, 500000]

# Uniform alpha grid for the output table
ALPHA_MIN = -5.0
ALPHA_MAX = 30.0
ALPHA_STEP = 0.5


def hoerner_cl(alpha_deg):
    """Hoerner flat-plate lift: Cl = 2*sin(a)*cos(a)"""
    a = math.radians(alpha_deg)
    return 2 * math.sin(a) * math.cos(a)


def hoerner_cd(alpha_deg):
    """Hoerner flat-plate drag: Cd = 2*sin²(a)"""
    a = math.radians(alpha_deg)
    return 2 * math.sin(a) ** 2


def find_stall(alphas, cls, re):
    """Find stall alpha using slope-based detection.

    Stall is where dCl/dalpha drops below 50% of the linear-region slope.
    For very low Re (<30k) where Xfoil doesn't see classical stall,
    use an empirical estimate: alpha_stall = 7 + 6*min(sqrt(Re/100k), 1).
    """
    # Compute linear-region slope (alpha 0-4°)
    cl_0 = interpolate_xfoil(alphas, cls, 0.0)
    cl_4 = interpolate_xfoil(alphas, cls, 4.0)
    linear_slope = (cl_4 - cl_0) / 4.0  # per degree

    if linear_slope < 0.01:
        # Very low Re, no meaningful lift slope
        re_norm = re / 100000
        stall_a = 7.0 + 6.0 * min(math.sqrt(re_norm), 1.0)
        cl_max = max(c for a, c in zip(alphas, cls) if a <= stall_a + 5)
        return stall_a, cl_max

    # Find where slope drops below 50% of linear slope
    threshold = linear_slope * 0.5
    stall_alpha = None
    for i in range(1, len(alphas) - 1):
        if alphas[i] < 4:
            continue  # skip linear region
        local_slope = (cls[i + 1] - cls[i - 1]) / (alphas[i + 1] - alphas[i - 1])
        if local_slope < threshold:
            stall_alpha = alphas[i]
            break

    if stall_alpha is None:
        # No clear stall detected (low Re) — use empirical
        re_norm = re / 100000
        stall_alpha = 7.0 + 6.0 * min(math.sqrt(re_norm), 1.0)

    # Cl_max = max Cl up to stall + 3°
    cl_max = max(c for a, c in zip(alphas, cls) if a <= stall_alpha + 3)

    return stall_alpha, cl_max


def interpolate_xfoil(xfoil_alphas, xfoil_values, target_alpha):
    """Linear interpolation within xfoil data."""
    if target_alpha <= xfoil_alphas[0]:
        return xfoil_values[0]
    if target_alpha >= xfoil_alphas[-1]:
        return xfoil_values[-1]
    for i in range(len(xfoil_alphas) - 1):
        if xfoil_alphas[i] <= target_alpha <= xfoil_alphas[i + 1]:
            t = (target_alpha - xfoil_alphas[i]) / (xfoil_alphas[i + 1] - xfoil_alphas[i])
            return xfoil_values[i] * (1 - t) + xfoil_values[i + 1] * t
    return xfoil_values[-1]


def build_polar_row(xfoil_alphas, xfoil_cl, xfoil_cd, stall_alpha, cl_max):
    """Build Cl and Cd arrays on the uniform alpha grid.

    - Below stall+2°: use pure Xfoil data
    - Between stall+2° and stall+12°: blend Xfoil → Hoerner
    - Above stall+12°: pure Hoerner flat-plate
    """
    blend_start = stall_alpha + 2.0   # Xfoil still reasonable here
    blend_end = stall_alpha + 12.0    # full Hoerner by here

    cl_out = []
    cd_out = []

    alpha = ALPHA_MIN
    while alpha <= ALPHA_MAX + 0.01:
        if alpha <= blend_start:
            # Pure Xfoil
            cl = interpolate_xfoil(xfoil_alphas, xfoil_cl, alpha)
            cd = interpolate_xfoil(xfoil_alphas, xfoil_cd, alpha)
        elif alpha >= blend_end:
            # Pure Hoerner
            cl = hoerner_cl(alpha)
            cd = hoerner_cd(alpha)
        else:
            # Blend
            t = (alpha - blend_start) / (blend_end - blend_start)
            t = 3 * t * t - 2 * t * t * t  # smoothstep

            cl_xf = interpolate_xfoil(xfoil_alphas, xfoil_cl, alpha)
            cd_xf = interpolate_xfoil(xfoil_alphas, xfoil_cd, alpha)
            cl_hp = hoerner_cl(alpha)
            cd_hp = hoerner_cd(alpha)

            cl = cl_xf * (1 - t) + cl_hp * t
            cd = cd_xf * (1 - t) + cd_hp * t

        cl_out.append(round(cl, 6))
        cd_out.append(round(cd, 6))
        alpha += ALPHA_STEP

    return cl_out, cd_out


def format_array(arr, indent=2):
    """Format a number array as a compact TypeScript literal."""
    # Group in lines of 10 values
    lines = []
    for i in range(0, len(arr), 10):
        chunk = arr[i:i+10]
        lines.append(", ".join(f"{v}" for v in chunk))
    sep = ",\n" + " " * indent
    return "[" + sep.join(lines) + "]"


def main():
    with open(INFILE) as f:
        data = json.load(f)

    # Build uniform alpha array
    n_alpha = int((ALPHA_MAX - ALPHA_MIN) / ALPHA_STEP) + 1
    alphas_uniform = [round(ALPHA_MIN + i * ALPHA_STEP, 1) for i in range(n_alpha)]

    all_cl = []
    all_cd = []
    all_cl_max = []
    all_stall_alpha = []

    for re in RE_LIST:
        d = data[str(re)]
        stall_alpha, cl_max = find_stall(d['alphas'], d['cl'], re)
        all_stall_alpha.append(round(stall_alpha, 1))
        all_cl_max.append(round(cl_max, 4))

        cl_row, cd_row = build_polar_row(
            d['alphas'], d['cl'], d['cd'],
            stall_alpha, cl_max
        )
        all_cl.append(cl_row)
        all_cd.append(cd_row)

        print(f"Re={re:>7d}  stall={stall_alpha:5.1f}°  Cl_max={cl_max:.4f}  "
              f"Cl@0={interpolate_xfoil(d['alphas'], d['cl'], 0):.4f}  "
              f"Cd_min={min(d['cd']):.6f}")

    # Generate TypeScript source
    ts = f"""/**
 * NACA 4412 airfoil polar data — Xfoil-generated.
 *
 * Source: Xfoil 6.97, Ncrit=5, free transition.
 * Post-stall: Hoerner flat-plate blending (smoothstep, stall+2° to stall+12°).
 *
 * Re range: {RE_LIST[0]:,} – {RE_LIST[-1]:,}
 * Alpha range: {ALPHA_MIN}° to {ALPHA_MAX}° in {ALPHA_STEP}° steps
 * Generated by: generate_polars.py + build_ts_polar.py
 */
import {{ AirfoilPolar }} from './index';

const RE_NUMBERS = {RE_LIST};
const ALPHAS = {alphas_uniform};

const CL_MAX = {all_cl_max};
const ALPHA_STALL = {all_stall_alpha};

const CL: number[][] = [
"""

    for i, row in enumerate(all_cl):
        ts += f"  // Re = {RE_LIST[i]}\n"
        ts += f"  {format_array(row, 2)},\n"

    ts += "];\n\nconst CD: number[][] = [\n"

    for i, row in enumerate(all_cd):
        ts += f"  // Re = {RE_LIST[i]}\n"
        ts += f"  {format_array(row, 2)},\n"

    ts += """];

export const NACA4412: AirfoilPolar = {
  name: 'NACA4412-Xfoil',
  reNumbers: RE_NUMBERS,
  alphas: ALPHAS,
  cl: CL,
  cd: CD,
  clMax: CL_MAX,
  alphaStall: ALPHA_STALL,
};
"""

    with open(OUTFILE, 'w') as f:
        f.write(ts)

    print(f"\nWritten TypeScript polar to: {OUTFILE}")
    print(f"Alpha points: {n_alpha}, Re points: {len(RE_LIST)}")
    print(f"Total table entries: {n_alpha * len(RE_LIST) * 2}")


if __name__ == "__main__":
    main()
