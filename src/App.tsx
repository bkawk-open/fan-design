import { useState, useMemo, useCallback } from 'react';
import {
  RoomConfig,
  FilterConfig,
  BladeParams,
  InlineConfig,
  StatorParams,
  DEFAULT_BLADES,
  DEFAULT_STATOR,
  DUCT_SIZES,
} from './types';
import { PerformancePanel } from './components/PerformancePanel';
import { FanPreview3D } from './components/FanPreview3D';
import { BladeProfileSVG } from './components/BladeProfileSVG';
import { ExportButton } from './components/ExportButton';
import { computePerformance } from './engine/aerodynamics';
import { optimizeForNoise, optimizeInline, optimizeInlineWithStator } from './engine/optimizer';
import { DuctConfig, DEFAULT_DUCT } from './engine/ductEffects';

/**
 * Convert direct targets (m³/hr + Pa) into room/filter configs
 * that the engine understands.
 */
function targetsToConfig(flowM3h: number, pressurePa: number): { room: RoomConfig; filter: FilterConfig } {
  // Room: 100×100×100cm = 1 m³, airChanges = flowM3h
  const room: RoomConfig = { width: 100, depth: 100, height: 100, airChanges: flowM3h };
  // Filter: pressure minus 10 Pa duct loss (totalStaticPressure adds 10)
  const filter: FilterConfig = { preset: 'custom', pressurePa: Math.max(0, pressurePa - 10) };
  return { room, filter };
}

export default function App() {
  // Direct targets
  // Grow room 120×120×175cm, 60 air changes/hr, medium carbon filter
  const [targetFlowM3h, setTargetFlowM3h] = useState(150);
  const [targetPressurePa, setTargetPressurePa] = useState(120);

  const { room, filter } = useMemo(
    () => targetsToConfig(targetFlowM3h, targetPressurePa),
    [targetFlowM3h, targetPressurePa],
  );

  const [blades, setBlades] = useState<BladeParams>(DEFAULT_BLADES);
  const [duct, setDuct] = useState<DuctConfig>(DEFAULT_DUCT);
  const [stator, setStator] = useState<StatorParams>(DEFAULT_STATOR);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeStatus, setOptimizeStatus] = useState('');

  const [mode, setMode] = useState<'free' | 'inline'>('inline');
  const [ductSize, setDuctSize] = useState(200);
  const [useStator, setUseStator] = useState(true);

  const handleOptimize = useCallback(() => {
    setOptimizing(true);
    setOptimizeStatus('Searching...');
    setTimeout(() => {
      if (mode === 'inline') {
        const inlineCfg: InlineConfig = { enabled: true, ductDiameterMm: ductSize };
        const statorCfg: StatorParams = { ...DEFAULT_STATOR, enabled: useStator };

        if (useStator) {
          const result = optimizeInlineWithStator(room, filter, inlineCfg, (_best, noise, phase) => {
            setOptimizeStatus(`${phase} — ${noise} dB`);
          });
          setBlades(result.blades);
          setDuct(result.duct);
          setStator(result.stator);
        } else {
          const result = optimizeInline(room, filter, inlineCfg, (_best, noise, phase) => {
            setOptimizeStatus(`${phase} — ${noise} dB`);
          });
          setBlades(result.blades);
          setDuct(result.duct);
          setStator(statorCfg);
        }
      } else {
        const result = optimizeForNoise(room, filter, (_best, noise, phase) => {
          setOptimizeStatus(`${phase} — ${noise} dB`);
        });
        setBlades(result);
        setDuct(DEFAULT_DUCT);
        setStator({ ...DEFAULT_STATOR, enabled: false });
      }
      setOptimizing(false);
      setOptimizeStatus('');
    }, 50);
  }, [room, filter, mode, ductSize, useStator]);

  const metrics = useMemo(
    () => computePerformance(blades, room, filter, duct, stator),
    [blades, room, filter, duct, stator],
  );

  const settingsDump = useMemo(() => {
    const obj: Record<string, unknown> = {
      target: { flowM3h: targetFlowM3h, pressurePa: targetPressurePa },
      blades,
      metrics: {
        deliveredCFM: Math.round(metrics.deliveredCFM),
        deliveredM3h: Math.round(metrics.deliveredCFM / 0.588578),
        rpm: metrics.rpm,
        noisedB: metrics.noisedB,
        staticPressurePa: metrics.staticPressurePa,
        tipSpeedMs: metrics.tipSpeedMs,
        power: metrics.power,
        meetsRequirement: metrics.meetsRequirement,
      },
    };
    if (duct.hasDuct) obj.duct = duct;
    if (stator.enabled) obj.stator = stator;
    if (metrics.statorContribution) obj.statorContribution = metrics.statorContribution;
    if (metrics.ductCorrected) obj.ductCorrected = metrics.ductCorrected;
    return JSON.stringify(obj, null, 2);
  }, [blades, duct, stator, metrics, targetFlowM3h, targetPressurePa]);

  const noiseClass =
    metrics.noisedB < 45 ? 'good' : metrics.noisedB < 60 ? 'warn' : 'bad';

  return (
    <div className="app">
      <header className="header">
        <h1>Fan Designer</h1>
        <div className="header-metrics">
          <div className="metric">
            <span className="metric-label">Noise:</span>
            <span className={`metric-value ${noiseClass}`}>
              {metrics.noisedB} dB
            </span>
          </div>
          <div className="metric">
            <span className="metric-label">m3/h:</span>
            <span
              className={`metric-value ${metrics.meetsRequirement ? 'good' : 'bad'}`}
            >
              {Math.round(metrics.deliveredCFM / 0.588578)}
            </span>
          </div>
          <div className="metric">
            <span className="metric-label">RPM:</span>
            <span className="metric-value">{metrics.rpm.toLocaleString()}</span>
          </div>
          <div className="metric">
            <span className="metric-label">Power:</span>
            <span className="metric-value">{metrics.power} W</span>
          </div>
        </div>
      </header>

      <div className="main">
        <div className="viewport">
          <div className="viewport-3d">
            <FanPreview3D blades={blades} duct={duct} stator={stator} />
          </div>
          <div className="viewport-2d">
            <BladeProfileSVG blades={blades} />
          </div>
        </div>

        <div className="sidebar">
          <div className="panel">
            <div className="panel-title">Target</div>
            <div className="input-row">
              <label>Airflow</label>
              <div>
                <input
                  type="number"
                  value={targetFlowM3h}
                  onChange={e => {
                    const v = parseFloat(e.target.value);
                    if (!isNaN(v) && v > 0) setTargetFlowM3h(v);
                  }}
                  min={10}
                  max={2000}
                  step={10}
                />
                <span className="input-unit">m3/h</span>
              </div>
            </div>
            <div className="input-row">
              <label>Pressure</label>
              <div>
                <input
                  type="number"
                  value={targetPressurePa}
                  onChange={e => {
                    const v = parseFloat(e.target.value);
                    if (!isNaN(v) && v >= 0) setTargetPressurePa(v);
                  }}
                  min={0}
                  max={2000}
                  step={10}
                />
                <span className="input-unit">Pa</span>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">Optimization</div>

            <div className="input-row">
              <label>Mode</label>
              <select
                className="select-full"
                value={mode}
                onChange={e => setMode(e.target.value as 'free' | 'inline')}
              >
                <option value="free">Free air</option>
                <option value="inline">Inline duct</option>
              </select>
            </div>

            {mode === 'inline' && (
              <>
                <div className="input-row">
                  <label>Duct size</label>
                  <select
                    className="select-full"
                    value={ductSize}
                    onChange={e => setDuctSize(Number(e.target.value))}
                  >
                    {DUCT_SIZES.map(s => (
                      <option key={s} value={s}>{s} mm</option>
                    ))}
                  </select>
                </div>

                <div className="input-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={useStator}
                      onChange={e => setUseStator(e.target.checked)}
                      style={{ marginRight: 6 }}
                    />
                    Stator (guide vanes)
                  </label>
                </div>
              </>
            )}

            <button
              className="export-btn optimize-btn"
              onClick={handleOptimize}
              disabled={optimizing}
              style={{ width: '100%', marginTop: 8 }}
            >
              {optimizing ? optimizeStatus || 'Optimizing...' : 'Optimize'}
            </button>
          </div>

          <PerformancePanel metrics={metrics} />

          <div className="panel">
            <div className="panel-title">Settings (copy/paste)</div>
            <textarea
              readOnly
              value={settingsDump}
              style={{
                width: '100%',
                minHeight: 200,
                fontFamily: 'monospace',
                fontSize: '0.75em',
                background: '#0d1117',
                color: '#c9d1d9',
                border: '1px solid #30363d',
                borderRadius: 4,
                padding: 8,
                resize: 'vertical',
              }}
              onClick={e => (e.target as HTMLTextAreaElement).select()}
            />
          </div>

          <ExportButton blades={blades} stator={stator} />
        </div>
      </div>
    </div>
  );
}
