import * as THREE from 'three';
import { BladeParams } from '../types';
import { computeAllSections, Point3D } from './bladeSections';

/**
 * Generate Three.js blade mesh from shared blade section geometry.
 * The section computation is shared with STEP export (bladeSections.ts)
 * to guarantee geometric consistency between preview and CAD output.
 */
export function generateBladeGeometry(params: BladeParams): THREE.BufferGeometry {
  const stations = 12;
  const profilePts = 20; // lower resolution for realtime preview
  const profilePoints = (profilePts + 1) * 2; // upper + lower contour points

  const sections = computeAllSections(params, stations, profilePts);

  // Build mesh by connecting adjacent sections
  const vertices: number[] = [];
  const indices: number[] = [];

  // Flatten sections into vertex array
  for (const sec of sections) {
    for (let p = 0; p < profilePoints; p++) {
      const idx = p % sec.points.length;
      const pt = sec.points[idx];
      vertices.push(pt.x, pt.y, pt.z);
    }
  }

  // Create triangles between adjacent sections
  for (let s = 0; s < stations; s++) {
    for (let p = 0; p < profilePoints; p++) {
      const nextP = (p + 1) % profilePoints;
      const a = s * profilePoints + p;
      const b = s * profilePoints + nextP;
      const c = (s + 1) * profilePoints + p;
      const d = (s + 1) * profilePoints + nextP;

      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  return geometry;
}

/** @deprecated Use generateHubMesh from hubGeometry.ts instead */
export function generateHubGeometry(params: BladeParams): THREE.CylinderGeometry {
  const hubRadius = (params.diameter / 1000) * params.hubRatio * 0.5;
  const hubHeight = hubRadius * 0.8;
  return new THREE.CylinderGeometry(hubRadius, hubRadius * 0.9, hubHeight, 32);
}

// Generate serration geometry on trailing edge (simplified bumps)
export function generateSerrationGeometry(
  params: BladeParams,
): THREE.BufferGeometry | null {
  if (!params.serrations) return null;

  const diamM = params.diameter / 1000;
  const hubRadius = (diamM * params.hubRatio) / 2;
  const tipRadius = diamM / 2;
  const span = tipRadius - hubRadius;

  const teethCount = 12;
  const toothHeight = (params.chord / 1000) * 0.08;
  const toothWidth = span / teethCount;

  const verts: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i < teethCount; i++) {
    const r = hubRadius + (i + 0.5) * toothWidth;
    const baseIdx = i * 3;

    // Triangle tooth
    verts.push(-toothHeight, r - toothWidth * 0.4, 0);
    verts.push(-toothHeight, r + toothWidth * 0.4, 0);
    verts.push(-toothHeight * 2, r, 0);

    idx.push(baseIdx, baseIdx + 1, baseIdx + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
