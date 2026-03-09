export interface RoomConfig {
  width: number;   // cm
  depth: number;   // cm
  height: number;  // cm
  airChanges: number; // per hour
}

export type FilterPreset = 'none' | 'light' | 'medium' | 'heavy' | 'custom';

export interface FilterConfig {
  preset: FilterPreset;
  pressurePa: number;
}

export type SurfaceFinish = 'clean' | 'injection_mold' | 'fdm_fine' | 'fdm_coarse';

export interface BladeParams {
  diameter: number;     // mm, 100–500
  bladeCount: number;   // 2–9
  pitchAngle: number;   // deg, 10–45
  chord: number;        // mm, 15–80
  taper: number;        // %, 0–70
  sweep: number;        // %, 0–60
  serrations: boolean;
  hubRatio: number;     // 0.25–0.5
  surfaceFinish?: SurfaceFinish; // default 'clean'
  twistBias?: number;           // -0.5 to +1.0, default 0 (free-vortex). Positive = hub-loaded
  tipTaperExp?: number;         // 1.0 (linear) to 3.0 (aggressive elliptical). Default 1.0
  serrationHeight?: number;     // multiplier on δ*, range 1–6, default 3
  serrationWavelength?: number; // multiplier on δ*, range 0.5–4, default 2
}

export interface PerformanceMetrics {
  requiredCFM: number;
  deliveredCFM: number;
  rpm: number;
  noisedB: number;
  staticPressurePa: number;
  tipSpeedMs: number;
  meetsRequirement: boolean;
  bladesOverlap: boolean;
  bladesStalled: boolean;
  power: number; // watts
  /** Duct-corrected values (only present when duct is enabled) */
  ductCorrected?: {
    deliveredCFM: number;
    staticPressurePa: number;
    noisedB: number;
    power: number;
  };
  /** Stator contribution (only present when stator is enabled) */
  statorContribution?: {
    pressureRecoveryPa: number;
    rotorPressurePa: number;
    rpmReduction: number;       // percentage vs single-stage
  };
}

export const FILTER_PRESETS: Record<FilterPreset, { label: string; pressure: number }> = {
  none: { label: 'None (free air)', pressure: 0 },
  light: { label: 'Light carbon filter', pressure: 50 },
  medium: { label: 'Medium carbon filter', pressure: 100 },
  heavy: { label: 'Heavy carbon / HEPA', pressure: 250 },
  custom: { label: 'Custom', pressure: 0 },
};

export const DEFAULT_ROOM: RoomConfig = {
  width: 120,
  depth: 120,
  height: 175,
  airChanges: 60,
};

export const DEFAULT_FILTER: FilterConfig = {
  preset: 'medium',
  pressurePa: 100,
};

/** Standard inline duct sizes (mm inner diameter) */
export const DUCT_SIZES = [100, 125, 150, 200, 250, 315] as const;

export interface InlineConfig {
  enabled: boolean;
  /** Duct inner diameter in mm */
  ductDiameterMm: number;
}

export const DEFAULT_INLINE: InlineConfig = {
  enabled: false,
  ductDiameterMm: 200,
};

export interface StatorParams {
  enabled: boolean;       // toggle on/off
  bladeCount: number;     // 9–15 (avoid integer multiples of rotor count)
  chord: number;          // mm, 10–60
  axialGap: number;       // mm, rotor TE to stator LE, 5–30
  efficiency: number;     // swirl recovery η, 0.60–0.90
  taper: number;          // %, 0–50
  sweep: number;          // %, 0–30
}

export const DEFAULT_STATOR: StatorParams = {
  enabled: false,
  bladeCount: 9,
  chord: 18,
  axialGap: 10,
  efficiency: 0.75,
  taper: 20,
  sweep: 10,
};

export const DEFAULT_BLADES: BladeParams = {
  diameter: 150,
  bladeCount: 7,
  pitchAngle: 20,
  chord: 22,
  taper: 30,
  sweep: 20,
  serrations: false,
  hubRatio: 0.35,
};
