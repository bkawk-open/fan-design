import { RoomConfig, FilterConfig } from '../types';

const CM3_TO_M3 = 1e-6;
const M3H_TO_CFM = 0.588578;

export function roomVolume(room: RoomConfig): number {
  return room.width * room.depth * room.height * CM3_TO_M3;
}

export function requiredM3H(room: RoomConfig): number {
  return roomVolume(room) * room.airChanges;
}

export function requiredCFM(room: RoomConfig): number {
  return requiredM3H(room) * M3H_TO_CFM;
}

/**
 * Design-point static pressure (fixed estimate).
 * Kept for backward compatibility -- returns filter pressure + a flat duct loss.
 */
export function totalStaticPressure(filter: FilterConfig, ductLossPa: number = 10): number {
  return filter.pressurePa + ductLossPa;
}

/**
 * Reference duct flow rate: 150 mm diameter duct at 3 m/s.
 * Q = pi * r^2 * v  (r = 0.075 m)
 */
const DUCT_REF_FLOW_M3S = Math.PI * 0.075 * 0.075 * 3;

/**
 * Duct loss at the reference flow rate (Pa).
 */
const DUCT_REF_PRESSURE_PA = 10;

/**
 * Total system pressure at a given flow rate.
 * Both filter and duct losses scale with Q^2 (parabolic P-Q curve).
 *
 * Filter:  P_filter(Q) = P_filter_ref * (Q / Q_design)^2
 *   At the design flow rate, filter pressure equals the preset value.
 *
 * Duct:    P_duct(Q) = 10 * (Q / Q_duct_ref)^2
 *   Darcy-Weisbach style scaling -- 10 Pa at 3 m/s through a 150 mm duct.
 *
 * @param filter        Filter configuration (provides reference pressure drop)
 * @param flowM3s       Actual volumetric flow rate (m^3/s)
 * @param designFlowM3s Design-point volumetric flow rate (m^3/s)
 * @returns             Total system static pressure (Pa)
 */
export function systemPressure(
  filter: FilterConfig,
  flowM3s: number,
  designFlowM3s: number,
): number {
  // Guard: avoid division by zero when design flow is not yet set
  if (designFlowM3s === 0) return 0;

  // Filter: reference pressure at design flow, scales with Q^2
  const filterPa = filter.pressurePa * (flowM3s / designFlowM3s) ** 2;

  // Duct loss: 10 Pa at reference conditions, scales with Q^2
  const ductPa = DUCT_REF_PRESSURE_PA * (flowM3s / DUCT_REF_FLOW_M3S) ** 2;

  return filterPa + ductPa;
}
