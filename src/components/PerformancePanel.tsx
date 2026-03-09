import { PerformanceMetrics } from '../types';

interface Props {
  metrics: PerformanceMetrics;
}

export function PerformancePanel({ metrics }: Props) {
  const dc = metrics.ductCorrected;
  const noise = dc?.noisedB ?? metrics.noisedB;
  const pressure = dc?.staticPressurePa ?? metrics.staticPressurePa;
  const power = dc?.power ?? metrics.power;
  const deliveredCFM = dc?.deliveredCFM ?? metrics.deliveredCFM;

  return (
    <div className="panel">
      <div className="panel-title">Performance{dc ? ' (with duct)' : ''}</div>
      <div className="perf-grid">
        <div className="perf-item">
          <div className="perf-item-label">Noise</div>
          <div className="perf-item-value">
            {noise}
            <span className="perf-item-unit">dBA</span>
          </div>
        </div>
        <div className="perf-item">
          <div className="perf-item-label">m³/h</div>
          <div className="perf-item-value" style={{ color: metrics.meetsRequirement ? 'var(--success)' : 'var(--danger)' }}>
            {Math.round(deliveredCFM / 2118.88 * 3600)}
          </div>
        </div>
        <div className="perf-item">
          <div className="perf-item-label">RPM</div>
          <div className="perf-item-value">
            {metrics.rpm.toLocaleString()}
          </div>
        </div>
        <div className="perf-item">
          <div className="perf-item-label">Pressure</div>
          <div className="perf-item-value">
            {pressure}
            <span className="perf-item-unit">Pa</span>
          </div>
        </div>
        <div className="perf-item">
          <div className="perf-item-label">Power</div>
          <div className="perf-item-value">
            {power}
            <span className="perf-item-unit">W</span>
          </div>
        </div>
        <div className="perf-item">
          <div className="perf-item-label">Tip speed</div>
          <div className="perf-item-value">
            {metrics.tipSpeedMs}
            <span className="perf-item-unit">m/s</span>
          </div>
        </div>
      </div>
      {metrics.statorContribution && (
        <>
          <div className="panel-title" style={{ marginTop: 12 }}>Stator Recovery</div>
          <div className="perf-grid">
            <div className="perf-item">
              <div className="perf-item-label">Stator pressure</div>
              <div className="perf-item-value" style={{ color: 'var(--success)' }}>
                +{metrics.statorContribution.pressureRecoveryPa}
                <span className="perf-item-unit">Pa</span>
              </div>
            </div>
            <div className="perf-item">
              <div className="perf-item-label">Rotor pressure</div>
              <div className="perf-item-value">
                {metrics.statorContribution.rotorPressurePa}
                <span className="perf-item-unit">Pa</span>
              </div>
            </div>
            <div className="perf-item">
              <div className="perf-item-label">RPM reduction</div>
              <div className="perf-item-value" style={{ color: 'var(--success)' }}>
                {metrics.statorContribution.rpmReduction > 0 ? '-' : ''}{metrics.statorContribution.rpmReduction}
                <span className="perf-item-unit">%</span>
              </div>
            </div>
          </div>
        </>
      )}
      {metrics.bladesOverlap && (
        <div className="status-badge fail">Blades overlap</div>
      )}
      {metrics.bladesStalled && (
        <div className="status-badge fail">Blades stalled — reduce pitch angle</div>
      )}
      {metrics.ductCorrected && (
        <>
          <div className="panel-title" style={{ marginTop: 12 }}>With Duct</div>
          <div className="perf-grid">
            <div className="perf-item">
              <div className="perf-item-label">Delivered</div>
              <div className="perf-item-value">
                {Math.round(metrics.ductCorrected.deliveredCFM)}
                <span className="perf-item-unit">CFM</span>
              </div>
            </div>
            <div className="perf-item">
              <div className="perf-item-label">Pressure</div>
              <div className="perf-item-value">
                {metrics.ductCorrected.staticPressurePa}
                <span className="perf-item-unit">Pa</span>
              </div>
            </div>
            <div className="perf-item">
              <div className="perf-item-label">Noise</div>
              <div className="perf-item-value">
                {metrics.ductCorrected.noisedB}
                <span className="perf-item-unit">dB</span>
              </div>
            </div>
            <div className="perf-item">
              <div className="perf-item-label">Power</div>
              <div className="perf-item-value">
                {metrics.ductCorrected.power}
                <span className="perf-item-unit">W</span>
              </div>
            </div>
          </div>
        </>
      )}
      <div
        className={`status-badge ${metrics.meetsRequirement ? 'pass' : 'fail'}`}
      >
        {metrics.meetsRequirement ? 'Meets requirement' : 'Below requirement'}
      </div>
    </div>
  );
}
