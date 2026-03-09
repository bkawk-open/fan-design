import { BladeParams } from '../types';

interface Props {
  blades: BladeParams;
}

export function BladeProfileSVG({ blades }: Props) {
  const size = 180;
  const cx = size / 2;
  const cy = size / 2;
  const scale = size / (blades.diameter * 1.15);

  const outerR = (blades.diameter / 2) * scale;
  const hubR = outerR * blades.hubRatio;

  // Generate blade outlines
  const bladePaths: string[] = [];
  for (let i = 0; i < blades.bladeCount; i++) {
    const angle = (i * 360) / blades.bladeCount;
    const angleRad = (angle * Math.PI) / 180;

    // Blade shape: root chord to tapered tip chord
    const rootChord = blades.chord * scale;
    const tipChord = rootChord * (1 - blades.taper / 100);
    const span = outerR - hubR;

    // Sweep offset at tip
    const sweepOff = (blades.sweep / 100) * rootChord * 0.5;

    // Points in blade-local coords (along span, perpendicular to span)
    const p1x = -rootChord / 2;
    const p1y = hubR;
    const p2x = rootChord / 2;
    const p2y = hubR;
    const p3x = sweepOff + tipChord / 2;
    const p3y = hubR + span;
    const p4x = sweepOff - tipChord / 2;
    const p4y = hubR + span;

    // Rotate all points
    const rotate = (px: number, py: number) => {
      const rx = px * Math.cos(angleRad) - py * Math.sin(angleRad);
      const ry = px * Math.sin(angleRad) + py * Math.cos(angleRad);
      return [cx + rx, cy + ry];
    };

    const [x1, y1] = rotate(p1x, p1y);
    const [x2, y2] = rotate(p2x, p2y);
    const [x3, y3] = rotate(p3x, p3y);
    const [x4, y4] = rotate(p4x, p4y);

    bladePaths.push(`M${x1},${y1} L${x2},${y2} L${x3},${y3} L${x4},${y4} Z`);
  }

  return (
    <svg className="blade-svg" viewBox={`0 0 ${size} ${size}`}>
      {/* Outer circle */}
      <circle
        cx={cx}
        cy={cy}
        r={outerR}
        fill="none"
        stroke="#30363d"
        strokeWidth={0.5}
        strokeDasharray="3,3"
      />
      {/* Hub circle */}
      <circle cx={cx} cy={cy} r={hubR} fill="#21262d" stroke="#444" strokeWidth={0.5} />
      {/* Blades */}
      {bladePaths.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="rgba(88,166,255,0.25)"
          stroke="#58a6ff"
          strokeWidth={0.8}
        />
      ))}
      {/* Center dot */}
      <circle cx={cx} cy={cy} r={2} fill="#58a6ff" />
    </svg>
  );
}
