import { DuctConfig, DEFAULT_DUCT, optimizeDuct } from '../engine/ductEffects';

interface Props {
  duct: DuctConfig;
  onChange: (duct: DuctConfig) => void;
  fanDiameterMm: number;
  hubRatio: number;
}

interface DuctSliderDef {
  key: keyof DuctConfig;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}

const SLIDERS: DuctSliderDef[] = [
  { key: 'tipClearanceMm', label: 'Tip clearance', min: 0.2, max: 3, step: 0.1, unit: 'mm' },
  { key: 'inletBellRatio', label: 'Inlet bell r/D', min: 0, max: 0.2, step: 0.005, unit: '' },
  { key: 'diffuserRatio', label: 'Diffuser A ratio', min: 1.0, max: 1.5, step: 0.01, unit: '' },
  { key: 'shroudLengthRatio', label: 'Shroud L/D', min: 0.1, max: 1.0, step: 0.01, unit: '' },
];

export function DuctPanel({ duct, onChange, fanDiameterMm, hubRatio }: Props) {
  const handleOptimize = (objective: 'pressure' | 'noise' | 'balanced') => {
    const maxOuter = fanDiameterMm + 10; // 5mm clearance each side max
    const opt = optimizeDuct(fanDiameterMm, hubRatio, maxOuter, objective);
    onChange(opt);
  };

  return (
    <div className="panel">
      <div className="panel-title">Duct / Shroud</div>
      <div className="toggle-row">
        <label>Enable duct</label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={duct.hasDuct}
            onChange={(e) => onChange({ ...duct, hasDuct: e.target.checked })}
          />
          <span className="toggle-track" />
          <span className="toggle-thumb" />
        </label>
      </div>
      {duct.hasDuct && (
        <>
          {SLIDERS.map(({ key, label, min, max, step, unit }) => (
            <div className="slider-row" key={key}>
              <div className="slider-header">
                <span className="slider-label">{label}</span>
                <span className="slider-value">
                  {(duct[key] as number).toFixed(step < 0.01 ? 3 : step < 0.1 ? 2 : 1)}
                  {unit && <span style={{ fontSize: 10, opacity: 0.6 }}> {unit}</span>}
                </span>
              </div>
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={duct[key] as number}
                onChange={(e) =>
                  onChange({ ...duct, [key]: parseFloat(e.target.value) })
                }
              />
            </div>
          ))}
          <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
            <button
              className="export-btn"
              style={{ fontSize: 11, padding: '5px 0' }}
              onClick={() => handleOptimize('balanced')}
            >
              Auto
            </button>
            <button
              className="export-btn"
              style={{ fontSize: 11, padding: '5px 0' }}
              onClick={() => handleOptimize('pressure')}
            >
              Max pressure
            </button>
            <button
              className="export-btn"
              style={{ fontSize: 11, padding: '5px 0' }}
              onClick={() => handleOptimize('noise')}
            >
              Min noise
            </button>
          </div>
        </>
      )}
    </div>
  );
}
