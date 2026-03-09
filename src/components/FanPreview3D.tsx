import { useRef, useMemo } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { BladeParams, StatorParams } from '../types';
import { generateBladeGeometry } from '../engine/bladeGeometry';
import { generateHubMesh, generateBladeFillets, statorAxialOffset } from '../engine/hubGeometry';
import { DuctConfig } from '../engine/ductEffects';
import { DuctMesh } from './DuctMesh';
import { computeBladeSection } from '../engine/bladeSections';

interface BladeProps {
  params: BladeParams;
  stator?: StatorParams;
}

/**
 * Generate stator vane geometry.
 * Stator vanes are flat plates twisted to match the estimated swirl angle.
 */
function generateStatorVaneGeometry(
  blades: BladeParams,
  stator: StatorParams,
  axialOffset: number,
): THREE.BufferGeometry {
  const diamM = blades.diameter / 1000;
  const hubR = (diamM * blades.hubRatio) / 2;
  const tipR = diamM / 2;
  const span = tipR - hubR;
  const statorChordM = stator.chord / 1000;

  const stations = 8;
  const chordPts = 6;

  const vertices: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s <= stations; s++) {
    const rNorm = s / stations;
    const r = hubR + rNorm * span;
    const localChord = statorChordM * Math.max(1 - (stator.taper / 100) * rNorm, 0.1);

    // Estimate swirl angle at this station (representative)
    // At design point, swirl ≈ atan(v_θ / v_axial)
    // Use a simplified estimate: more swirl at hub, less at tip
    const swirlAngle = Math.atan2(3.0 * (1 - rNorm * 0.5), 5.0);

    // Sweep offset for stator
    const sweepOffset = (stator.sweep / 100) * localChord * 0.5 * rNorm;

    for (let c = 0; c <= chordPts; c++) {
      const chordFrac = c / chordPts;
      const xChord = (chordFrac - 0.5) * localChord;

      // Twist the vane to match swirl
      const tangent = xChord * Math.cos(swirlAngle);
      const axial = xChord * Math.sin(swirlAngle) + axialOffset + sweepOffset;

      vertices.push(tangent, axial, r);
    }
  }

  // Connect stations
  const stride = chordPts + 1;
  for (let s = 0; s < stations; s++) {
    for (let c = 0; c < chordPts; c++) {
      const a = s * stride + c;
      const b = a + 1;
      const cc = (s + 1) * stride + c;
      const d = cc + 1;
      indices.push(a, cc, b);
      indices.push(b, cc, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function FanBlades({ params, stator }: BladeProps) {
  const groupRef = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (groupRef.current) {
      groupRef.current.rotation.y += delta * 0.3;
    }
  });

  const bladeGeo = useMemo(() => generateBladeGeometry(params), [params]);
  const hubGeo = useMemo(() => generateHubMesh(params, stator), [params, stator]);
  const filletGeo = useMemo(() => generateBladeFillets(params), [params]);

  const bladeAngles = useMemo(() => {
    const angles: number[] = [];
    for (let i = 0; i < params.bladeCount; i++) {
      angles.push((i * Math.PI * 2) / params.bladeCount);
    }
    return angles;
  }, [params.bladeCount]);

  return (
    <group ref={groupRef}>
      {/* Hub body */}
      <mesh geometry={hubGeo}>
        <meshStandardMaterial color="#555" metalness={0.8} roughness={0.3} />
      </mesh>

      {/* Blades + root fillets */}
      {bladeAngles.map((angle, i) => (
        <group key={i} rotation={[0, angle, 0]}>
          <mesh geometry={bladeGeo}>
            <meshStandardMaterial
              color="#7090b0"
              metalness={0.4}
              roughness={0.5}
              side={THREE.DoubleSide}
            />
          </mesh>
          {filletGeo && (
            <mesh geometry={filletGeo}>
              <meshStandardMaterial
                color="#667788"
                metalness={0.6}
                roughness={0.4}
              />
            </mesh>
          )}
        </group>
      ))}
    </group>
  );
}

/**
 * Stator vanes — STATIONARY (not in the rotating group).
 */
function StatorVanes({ blades, stator }: { blades: BladeParams; stator: StatorParams }) {
  const axialOff = useMemo(() => statorAxialOffset(blades, stator), [blades, stator]);
  const vaneGeo = useMemo(
    () => generateStatorVaneGeometry(blades, stator, axialOff),
    [blades, stator, axialOff],
  );

  const vaneAngles = useMemo(() => {
    const angles: number[] = [];
    for (let i = 0; i < stator.bladeCount; i++) {
      angles.push((i * Math.PI * 2) / stator.bladeCount);
    }
    return angles;
  }, [stator.bladeCount]);

  return (
    <group>
      {vaneAngles.map((angle, i) => (
        <group key={i} rotation={[0, angle, 0]}>
          <mesh geometry={vaneGeo}>
            <meshStandardMaterial
              color="#a07050"
              metalness={0.5}
              roughness={0.4}
              side={THREE.DoubleSide}
            />
          </mesh>
        </group>
      ))}
    </group>
  );
}

interface Props {
  blades: BladeParams;
  duct?: DuctConfig;
  stator?: StatorParams;
}

export function FanPreview3D({ blades, duct, stator }: Props) {
  const cameraDistance = (blades.diameter / 1000) * 2.5;

  return (
    <Canvas
      camera={{ position: [cameraDistance, cameraDistance * 0.6, cameraDistance], fov: 45 }}
      gl={{ antialias: true }}
    >
      <color attach="background" args={['#0d1117']} />
      <ambientLight intensity={0.4} />
      <directionalLight position={[5, 5, 5]} intensity={0.8} />
      <directionalLight position={[-3, 2, -2]} intensity={0.3} />
      <FanBlades params={blades} stator={stator} />
      {stator?.enabled && (
        <StatorVanes blades={blades} stator={stator} />
      )}
      {duct && duct.hasDuct && (
        <DuctMesh duct={duct} bladeParams={blades} />
      )}
      <gridHelper args={[1, 20, '#1a2030', '#141820']} />
      <OrbitControls enableDamping dampingFactor={0.1} />
    </Canvas>
  );
}
