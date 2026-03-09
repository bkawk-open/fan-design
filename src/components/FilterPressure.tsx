import { FilterConfig, FilterPreset, FILTER_PRESETS } from '../types';

interface Props {
  filter: FilterConfig;
  onChange: (filter: FilterConfig) => void;
}

export function FilterPressure({ filter, onChange }: Props) {
  const handlePreset = (preset: FilterPreset) => {
    if (preset === 'custom') {
      onChange({ preset, pressurePa: filter.pressurePa });
    } else {
      onChange({ preset, pressurePa: FILTER_PRESETS[preset].pressure });
    }
  };

  return (
    <div className="panel">
      <div className="panel-title">Filter Pressure</div>
      <select
        className="select-full"
        value={filter.preset}
        onChange={(e) => handlePreset(e.target.value as FilterPreset)}
      >
        {Object.entries(FILTER_PRESETS).map(([key, { label }]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
      <div className="input-row">
        <label>Static pressure</label>
        <div>
          <input
            type="number"
            value={filter.pressurePa}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              if (!isNaN(v) && v >= 0)
                onChange({ preset: 'custom', pressurePa: v });
            }}
            disabled={filter.preset !== 'custom'}
            min={0}
            max={500}
          />
          <span className="input-unit">Pa</span>
        </div>
      </div>
    </div>
  );
}
