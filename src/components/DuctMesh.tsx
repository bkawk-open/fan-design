import { useMemo } from 'react';
import * as THREE from 'three';
import { DuctConfig } from '../engine/ductEffects';
import { BladeParams } from '../types';

interface Props {
  duct: DuctConfig;
  bladeParams: BladeParams;
}

/**
 * Compute the actual maximum radial extent of the blade tips.
 *
 * Blade sections place all profile points at z=radius, but the chord
 * extends in the tangential (X) direction. After rotation around the
 * fan axis, the swept radius is sqrt(tangent² + radius²), which
 * exceeds the nominal tip radius when chord > 0.
 */
function bladeTipSweptRadius(params: BladeParams): number {
  const diamM = params.diameter / 1000;
  const hubRadius = (diamM * params.hubRatio) / 2;
  const tipRadius = diamM / 2;

  const taperFactor = 1 - (params.taper / 100);
  const tipChord = (params.chord / 1000) * taperFactor;

  const vAxialEst = 3.0;
  const omegaEst = (1500 * 2 * Math.PI) / 60;
  const r75 = hubRadius + 0.75 * (tipRadius - hubRadius);
  const phi75 = Math.atan2(vAxialEst, omegaEst * r75);
  const phiTip = Math.atan2(vAxialEst, omegaEst * tipRadius);
  const pitchRef = (params.pitchAngle * Math.PI) / 180;
  const pitchRad = pitchRef + (phiTip - phi75);

  const halfChord = tipChord / 2;
  const maxTangent = halfChord * Math.cos(pitchRad)
    + (params.sweep / 100) * tipChord * 0.5;

  return Math.sqrt(maxTangent * maxTangent + tipRadius * tipRadius);
}

/**
 * Build a duct profile (array of Vector2 points for LatheGeometry).
 * Points are (radius, y) where y is along the fan axis.
 */
function buildDuctProfile(
  shroudInnerR: number,
  shroudLength: number,
  bellRadius: number,
  exitRadius: number,
  wallOffset: number,
): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];

  // Fan plane at y=0; inlet at negative y, exit at positive y
  const fanPlaneOffset = shroudLength * 0.3;
  const inletY = -fanPlaneOffset;
  const exitY = shroudLength - fanPlaneOffset;

  // Inlet bell (quarter-ellipse, 15 segments)
  const bellSegs = 15;
  for (let i = 0; i <= bellSegs; i++) {
    const t = i / bellSegs;
    const angle = (1 - t) * Math.PI / 2;
    pts.push(new THREE.Vector2(
      shroudInnerR + wallOffset + bellRadius * Math.cos(angle),
      inletY - bellRadius * Math.sin(angle),
    ));
  }

  // Straight shroud (to 75% of length)
  const diffuserStartY = exitY - shroudLength * 0.25;
  const straightSegs = 10;
  for (let i = 1; i <= straightSegs; i++) {
    const t = i / straightSegs;
    pts.push(new THREE.Vector2(
      shroudInnerR + wallOffset,
      inletY + t * (diffuserStartY - inletY),
    ));
  }

  // Diffuser flare (last 25%)
  const diffuserSegs = 8;
  for (let i = 1; i <= diffuserSegs; i++) {
    const t = i / diffuserSegs;
    pts.push(new THREE.Vector2(
      shroudInnerR + wallOffset + (exitRadius - shroudInnerR) * t,
      diffuserStartY + t * (exitY - diffuserStartY),
    ));
  }

  return pts;
}

export function DuctMesh({ duct, bladeParams }: Props) {
  const innerGeo = useMemo(() => {
    if (!duct.hasDuct) return null;

    const fanDiamMm = bladeParams.diameter;
    const fanDiamM = fanDiamMm / 1000;
    const tipSweptR = bladeTipSweptRadius(bladeParams);
    const tipClearance = duct.tipClearanceMm / 1000;
    const shroudInnerR = tipSweptR + tipClearance;
    const shroudLength = duct.shroudLengthRatio * fanDiamM;
    const bellRadius = duct.inletBellRatio * fanDiamM;
    const exitRadius = shroudInnerR * Math.sqrt(duct.diffuserRatio);

    const profile = buildDuctProfile(shroudInnerR, shroudLength, bellRadius, exitRadius, 0);
    return new THREE.LatheGeometry(profile, 48);
  }, [duct, bladeParams]);

  const outerGeo = useMemo(() => {
    if (!duct.hasDuct) return null;

    const fanDiamMm = bladeParams.diameter;
    const fanDiamM = fanDiamMm / 1000;
    const tipSweptR = bladeTipSweptRadius(bladeParams);
    const tipClearance = duct.tipClearanceMm / 1000;
    const shroudInnerR = tipSweptR + tipClearance;
    const shroudLength = duct.shroudLengthRatio * fanDiamM;
    const bellRadius = duct.inletBellRatio * fanDiamM;
    const exitRadius = shroudInnerR * Math.sqrt(duct.diffuserRatio);
    const wallThick = Math.max(0.002, (fanDiamM / 2) * 0.04);

    const profile = buildDuctProfile(shroudInnerR, shroudLength, bellRadius, exitRadius, wallThick);
    return new THREE.LatheGeometry(profile, 48);
  }, [duct, bladeParams]);

  if (!innerGeo || !outerGeo) return null;

  return (
    <group>
      {/* Inner wall */}
      <mesh geometry={innerGeo}>
        <meshStandardMaterial
          color="#4a6a8a"
          metalness={0.6}
          roughness={0.3}
          side={THREE.BackSide}
          transparent
          opacity={0.4}
        />
      </mesh>
      {/* Outer wall */}
      <mesh geometry={outerGeo}>
        <meshStandardMaterial
          color="#4a6a8a"
          metalness={0.6}
          roughness={0.3}
          side={THREE.FrontSide}
          transparent
          opacity={0.4}
        />
      </mesh>
    </group>
  );
}
