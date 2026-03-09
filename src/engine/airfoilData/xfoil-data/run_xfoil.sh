#!/bin/bash
# Generate NACA 4412 polars at multiple Re numbers using Xfoil 6.97
# Ncrit=5 (appropriate for fan applications with moderate turbulence)
# PACC crashes in polwrit_, so we parse converged output from stdout instead.

OUTDIR="$(dirname "$0")"
XFOIL=/usr/local/bin/xfoil
RE_LIST="10000 20000 30000 50000 75000 100000 150000 200000 300000 500000"

# Build ALFA commands for -5 to 30 in 0.5 steps
# Start from 0 going up, then from 0 going down (helps convergence)
ALFAS_UP=""
for a in $(seq 0 0.5 30); do
  ALFAS_UP="${ALFAS_UP}ALFA $a
"
done
ALFAS_DOWN=""
for a in $(seq -0.5 -0.5 -5); do
  ALFAS_DOWN="${ALFAS_DOWN}ALFA $a
"
done

for RE in $RE_LIST; do
  OUTFILE="$OUTDIR/naca4412_re${RE}.csv"
  echo "Running Xfoil at Re=$RE..."

  # Run positive alphas
  RAW_UP=$(timeout 120 $XFOIL <<XEOF 2>&1
PLOP
G

NACA 4412
PANE
OPER
VISC $RE
VPAR
N 5

ITER 200
$ALFAS_UP
QUIT
XEOF
)

  # Run negative alphas (re-init from 0 for convergence)
  RAW_DOWN=$(timeout 60 $XFOIL <<XEOF 2>&1
PLOP
G

NACA 4412
PANE
OPER
VISC $RE
VPAR
N 5

ITER 200
ALFA 0
$ALFAS_DOWN
QUIT
XEOF
)

  # Parse converged results: extract final iteration for each alpha
  # Format: "a = XX.XXX  CL = X.XXXX" and "Cm = X.XXXX  CD = X.XXXXX  =>  CDf = X.XXXXX  CDp = X.XXXXX"
  # We want the last CL and CD for each alpha value
  echo "alpha,cl,cd,cm" > "$OUTFILE"

  python3 - "$OUTFILE" <<'PYEOF' <(echo "$RAW_UP"; echo "$RAW_DOWN")
import sys
import re

outfile = sys.argv[1]
data = {}

lines = sys.stdin.readlines()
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
    m2 = re.match(r'Cm\s*=\s*([\d.-]+)\s+CD\s*=\s*([\d.-]+)', line)
    if m2 and current_alpha is not None:
        cm = float(m2.group(1))
        cd = float(m2.group(2))
        # Store (overwrite to keep last converged value)
        data[current_alpha] = (current_cl, cd, cm)

# Write sorted by alpha
with open(outfile, 'w') as f:
    f.write("alpha,cl,cd,cm\n")
    for alpha in sorted(data.keys()):
        cl, cd, cm = data[alpha]
        f.write(f"{alpha:.1f},{cl:.6f},{cd:.6f},{cm:.6f}\n")

print(f"  -> {len(data)} converged points")
PYEOF

done

echo "Done."
