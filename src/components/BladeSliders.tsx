import { BladeParams, SurfaceFinish } from '../types';

interface Props {
  blades: BladeParams;
  onChange: (blades: BladeParams) => void;
}

interface SliderDef {
  key: keyof BladeParams;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}

const SLIDERS: SliderDef[] = [
  { key: 'diameter', label: 'Diameter', min: 50, max: 1000, step: 5, unit: 'mm' },
  { key: 'bladeCount', label: 'Blades', min: 2, max: 16, step: 1, unit: '' },
  { key: 'pitchAngle', label: 'Pitch', min: 5, max: 60, step: 1, unit: '°' },
  { key: 'chord', label: 'Chord', min: 5, max: 150, step: 1, unit: 'mm' },
  { key: 'taper', label: 'Taper', min: 0, max: 95, step: 1, unit: '%' },
  { key: 'sweep', label: 'Sweep', min: 0, max: 90, step: 1, unit: '%' },
  { key: 'hubRatio', label: 'Hub ratio', min: 0.15, max: 0.6, step: 0.01, unit: '' },
];

export function BladeSliders({ blades, onChange }: Props) {
  return (
    <div className="panel">
      <div className="panel-title">Blade Parameters</div>
      {SLIDERS.map(({ key, label, min, max, step, unit }) => (
        <div className="slider-row" key={key}>
          <div className="slider-header">
            <span className="slider-label">{label}</span>
            <span className="slider-value">
              {blades[key] as number}
              {unit && <span style={{ fontSize: 10, opacity: 0.6 }}> {unit}</span>}
            </span>
          </div>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={blades[key] as number}
            onChange={(e) =>
              onChange({ ...blades, [key]: parseFloat(e.target.value) })
            }
          />
        </div>
      ))}
      <div className="toggle-row">
        <label>Serrations</label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={blades.serrations}
            onChange={(e) =>
              onChange({ ...blades, serrations: e.target.checked })
            }
          />
          <span className="toggle-track" />
          <span className="toggle-thumb" />
        </label>
      </div>
      <div className="input-row">
        <label>Surface finish</label>
        <select
          className="select-full"
          style={{ width: 140 }}
          value={blades.surfaceFinish ?? 'clean'}
          onChange={(e) =>
            onChange({ ...blades, surfaceFinish: e.target.value as SurfaceFinish })
          }
        >
          <option value="clean">Clean (machined)</option>
          <option value="injection_mold">Injection mold</option>
          <option value="fdm_fine">FDM fine (0.1mm)</option>
          <option value="fdm_coarse">FDM coarse (0.3mm)</option>
        </select>
      </div>
    </div>
  );
}
