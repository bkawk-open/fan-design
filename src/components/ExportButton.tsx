import { useState } from 'react';
import { BladeParams, StatorParams } from '../types';
import { exportSTEP } from '../engine/stepExport';

interface Props {
  blades: BladeParams;
  stator?: StatorParams;
}

export function ExportButton({ blades, stator }: Props) {
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      await exportSTEP(blades, stator);
    } finally {
      setExporting(false);
    }
  };

  return (
    <button className="export-btn" onClick={handleExport} disabled={exporting}>
      {exporting ? 'Exporting...' : 'Export STEP'}
    </button>
  );
}
