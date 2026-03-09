import { useState } from 'react';
import {
  CalibrationPoint,
  CalibrationProfile,
  fitCalibration,
} from '../engine/calibration';

interface Props {
  calibration: CalibrationProfile | null;
  onChange: (cal: CalibrationProfile | null) => void;
}

export function CalibrationPanel({ calibration, onChange }: Props) {
  const [points, setPoints] = useState<CalibrationPoint[]>(
    calibration?.points ?? [],
  );
  const [editing, setEditing] = useState(false);

  const addPoint = () => {
    setPoints([...points, { rpm: 1000, measuredThrust: 0, predictedThrust: 0 }]);
    setEditing(true);
  };

  const updatePoint = (
    idx: number,
    field: keyof CalibrationPoint,
    value: number,
  ) => {
    const next = [...points];
    next[idx] = { ...next[idx], [field]: value };
    setPoints(next);
  };

  const removePoint = (idx: number) => {
    setPoints(points.filter((_, i) => i !== idx));
  };

  const apply = () => {
    if (points.length < 2) return;
    const cal = fitCalibration(points, 'Prototype');
    onChange(cal);
    setEditing(false);
  };

  const clear = () => {
    setPoints([]);
    onChange(null);
    setEditing(false);
  };

  return (
    <div className="panel">
      <div className="panel-title">Calibration</div>
      {calibration && !editing ? (
        <div>
          <div style={{ fontSize: 12, marginBottom: 6 }}>
            <span style={{ color: 'var(--text-secondary)' }}>Scale: </span>
            <span style={{ fontWeight: 600 }}>
              {calibration.thrustScale.toFixed(3)}
            </span>
            <span style={{ color: 'var(--text-secondary)', marginLeft: 12 }}>
              R²:{' '}
            </span>
            <span style={{ fontWeight: 600 }}>{calibration.r2.toFixed(3)}</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>
            {calibration.points.length} measurement points
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className="export-btn"
              style={{ fontSize: 11, padding: '4px 0' }}
              onClick={() => setEditing(true)}
            >
              Edit
            </button>
            <button
              className="export-btn"
              style={{ fontSize: 11, padding: '4px 0', background: 'var(--bg-tertiary)' }}
              onClick={clear}
            >
              Clear
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>
            Enter measured vs predicted thrust at 2+ RPM values.
          </div>
          {points.map((pt, i) => (
            <div
              key={i}
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1fr auto',
                gap: 4,
                marginBottom: 4,
                fontSize: 11,
              }}
            >
              <input
                type="number"
                placeholder="RPM"
                value={pt.rpm || ''}
                onChange={(e) => updatePoint(i, 'rpm', Number(e.target.value))}
                style={{
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border)',
                  borderRadius: 3,
                  color: 'var(--text-primary)',
                  padding: '3px 4px',
                  fontSize: 11,
                }}
              />
              <input
                type="number"
                placeholder="Meas. N"
                value={pt.measuredThrust || ''}
                onChange={(e) =>
                  updatePoint(i, 'measuredThrust', Number(e.target.value))
                }
                style={{
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border)',
                  borderRadius: 3,
                  color: 'var(--text-primary)',
                  padding: '3px 4px',
                  fontSize: 11,
                }}
              />
              <input
                type="number"
                placeholder="Pred. N"
                value={pt.predictedThrust || ''}
                onChange={(e) =>
                  updatePoint(i, 'predictedThrust', Number(e.target.value))
                }
                style={{
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border)',
                  borderRadius: 3,
                  color: 'var(--text-primary)',
                  padding: '3px 4px',
                  fontSize: 11,
                }}
              />
              <button
                onClick={() => removePoint(i)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--danger)',
                  cursor: 'pointer',
                  fontSize: 14,
                  padding: '0 4px',
                }}
              >
                x
              </button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
            <button
              className="export-btn"
              style={{ fontSize: 11, padding: '4px 0', background: 'var(--bg-tertiary)' }}
              onClick={addPoint}
            >
              + Add point
            </button>
            {points.length >= 2 && (
              <button
                className="export-btn"
                style={{ fontSize: 11, padding: '4px 0' }}
                onClick={apply}
              >
                Fit & Apply
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
