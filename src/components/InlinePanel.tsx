import { InlineConfig, DUCT_SIZES } from '../types';

interface Props {
  inline: InlineConfig;
  onChange: (cfg: InlineConfig) => void;
  onOptimize: () => void;
  optimizing: boolean;
  optimizeStatus: string;
}

export function InlinePanel({ inline, onChange, onOptimize, optimizing, optimizeStatus }: Props) {
  return (
    <div className="panel">
      <div className="panel-title">Inline Fan Mode</div>
      <div className="toggle-row">
        <label>Inline fan</label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={inline.enabled}
            onChange={(e) => onChange({ ...inline, enabled: e.target.checked })}
          />
          <span className="toggle-track" />
          <span className="toggle-thumb" />
        </label>
      </div>
      {inline.enabled && (
        <>
          <div className="input-row">
            <label>Duct diameter</label>
            <select
              style={{ width: 100 }}
              value={inline.ductDiameterMm}
              onChange={(e) =>
                onChange({ ...inline, ductDiameterMm: Number(e.target.value) })
              }
            >
              {DUCT_SIZES.map((d) => (
                <option key={d} value={d}>
                  {d} mm
                </option>
              ))}
            </select>
            <span className="input-unit"></span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '6px 0' }}>
            Fan: {inline.ductDiameterMm - 4} mm (2 mm wall clearance)
          </div>
          <button
            className="export-btn optimize-btn"
            onClick={onOptimize}
            disabled={optimizing}
            style={{ marginTop: 4 }}
          >
            {optimizing ? optimizeStatus || 'Optimizing...' : 'Optimize Inline Fan'}
          </button>
        </>
      )}
    </div>
  );
}
