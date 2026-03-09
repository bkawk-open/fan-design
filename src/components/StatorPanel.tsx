import { StatorParams } from '../types';
import { isValidStatorCount } from '../engine/stator';

interface Props {
  stator: StatorParams;
  rotorBladeCount: number;
  onChange: (stator: StatorParams) => void;
}

export function StatorPanel({ stator, rotorBladeCount, onChange }: Props) {
  const validCounts = [7, 9, 11, 13, 15].filter(n =>
    isValidStatorCount(rotorBladeCount, n),
  );

  const hasResonance = !isValidStatorCount(rotorBladeCount, stator.bladeCount);

  return (
    <div className="panel">
      <div className="panel-title">
        Stator (Guide Vanes)
        <label style={{ marginLeft: 'auto', fontSize: '0.85em', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={stator.enabled}
            onChange={e => onChange({ ...stator, enabled: e.target.checked })}
            style={{ marginRight: 6 }}
          />
          Enable
        </label>
      </div>

      {stator.enabled && (
        <>
          <div className="slider-row">
            <label>Blade count</label>
            <select
              value={stator.bladeCount}
              onChange={e => onChange({ ...stator, bladeCount: Number(e.target.value) })}
            >
              {validCounts.map(n => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>

          {hasResonance && (
            <div className="status-badge fail" style={{ marginBottom: 8 }}>
              Blade count creates resonance with rotor ({rotorBladeCount} blades)
            </div>
          )}

          <div className="slider-row">
            <label>Chord: {stator.chord} mm</label>
            <input
              type="range"
              min={10}
              max={60}
              step={1}
              value={stator.chord}
              onChange={e => onChange({ ...stator, chord: Number(e.target.value) })}
            />
          </div>

          <div className="slider-row">
            <label>Axial gap: {stator.axialGap} mm</label>
            <input
              type="range"
              min={5}
              max={30}
              step={1}
              value={stator.axialGap}
              onChange={e => onChange({ ...stator, axialGap: Number(e.target.value) })}
            />
          </div>

          <div className="slider-row">
            <label>Recovery efficiency: {Math.round(stator.efficiency * 100)}%</label>
            <input
              type="range"
              min={60}
              max={90}
              step={1}
              value={Math.round(stator.efficiency * 100)}
              onChange={e => onChange({ ...stator, efficiency: Number(e.target.value) / 100 })}
            />
          </div>

          <div className="slider-row">
            <label>Taper: {stator.taper}%</label>
            <input
              type="range"
              min={0}
              max={50}
              step={5}
              value={stator.taper}
              onChange={e => onChange({ ...stator, taper: Number(e.target.value) })}
            />
          </div>

          <div className="slider-row">
            <label>Sweep: {stator.sweep}%</label>
            <input
              type="range"
              min={0}
              max={30}
              step={5}
              value={stator.sweep}
              onChange={e => onChange({ ...stator, sweep: Number(e.target.value) })}
            />
          </div>
        </>
      )}
    </div>
  );
}
