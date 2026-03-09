import { BladeParams, StatorParams } from '../types';
import { computeAllSections, Point3D } from './bladeSections';
import { computeHubProfile, statorAxialOffset } from './hubGeometry';

/**
 * STEP file export using real blade geometry from the shared bladeSections module.
 *
 * Generates AP214 STEP with:
 * - Actual NACA 4412 airfoil sections at each radial station
 * - All blades via circular pattern
 * - Hub cylinder
 *
 * This is a pure-geometry STEP writer (B-spline wire loft approximation).
 * For full BRep solid lofting, opencascade.js integration is planned.
 */

export async function exportSTEP(params: BladeParams, stator?: StatorParams): Promise<void> {
  const stepContent = generateBladeLoftSTEP(params, stator);

  const blob = new Blob([stepContent], { type: 'application/step' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const suffix = stator?.enabled ? '_stator' : '';
  a.download = `fan_d${params.diameter}_b${params.bladeCount}_p${params.pitchAngle}${suffix}.step`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * For headless / test use: return the STEP string without triggering a download.
 */
export function generateSTEPString(params: BladeParams, stator?: StatorParams): string {
  return generateBladeLoftSTEP(params, stator);
}

// ── STEP entity counter ──
let eid = 0;
function nextId(): string {
  return `#${++eid}`;
}
function resetIds(): void {
  eid = 0;
}

// ── Helpers to emit STEP entities ──
function cartesianPoint(lines: string[], p: Point3D): string {
  const id = nextId();
  lines.push(`${id}=CARTESIAN_POINT('',(${fmt(p.x)},${fmt(p.y)},${fmt(p.z)}));`);
  return id;
}

function direction(lines: string[], dx: number, dy: number, dz: number): string {
  const id = nextId();
  lines.push(`${id}=DIRECTION('',(${fmt(dx)},${fmt(dy)},${fmt(dz)}));`);
  return id;
}

function axis2_3d(lines: string[], origin: string, zDir: string, xDir: string): string {
  const id = nextId();
  lines.push(`${id}=AXIS2_PLACEMENT_3D('',${origin},${zDir},${xDir});`);
  return id;
}

function polyline(lines: string[], pointIds: string[]): string {
  const id = nextId();
  lines.push(`${id}=POLYLINE('',(${pointIds.join(',')}));`);
  return id;
}

function fmt(n: number): string {
  // STEP uses mm — our geometry is in metres, convert
  const mm = n * 1000;
  return mm.toPrecision(8);
}

// ── Main generator ──
function generateBladeLoftSTEP(params: BladeParams, stator?: StatorParams): string {
  resetIds();
  const lines: string[] = [];
  const now = new Date().toISOString().replace(/[-:]/g, '').split('.')[0];

  // Higher resolution for CAD export
  const stations = 20;
  const profilePts = 40;

  // Compute blade 0 sections
  const sections = computeAllSections(params, stations, profilePts);

  // ── Build all blade entities ──
  const sectionPolylineIds: string[][] = []; // [blade][section]

  for (let b = 0; b < params.bladeCount; b++) {
    const bladeAngle = (b * 2 * Math.PI) / params.bladeCount;
    const cos = Math.cos(bladeAngle);
    const sin = Math.sin(bladeAngle);

    const bladePolylines: string[] = [];

    for (const sec of sections) {
      const pointIds: string[] = [];
      for (const pt of sec.points) {
        // Rotate around Y axis (fan axis) for each blade
        const rx = pt.x * cos - pt.z * sin;
        const rz = pt.x * sin + pt.z * cos;
        pointIds.push(cartesianPoint(lines, { x: rx, y: pt.y, z: rz }));
      }
      // Close the loop
      pointIds.push(pointIds[0]);
      bladePolylines.push(polyline(lines, pointIds));
    }

    sectionPolylineIds.push(bladePolylines);
  }

  // ── Hub body (surface of revolution sections) ──
  const hubProfile = computeHubProfile(params);
  const hubCircleIds: string[] = [];
  const hubSegs = 32;

  // Emit circular cross-sections at each hub profile station
  for (const profPt of hubProfile.points) {
    const r = profPt.x; // radius
    const y = profPt.y; // axial position
    if (r < 0.0001) continue; // skip degenerate tip points
    const hubPtIds: string[] = [];
    for (let i = 0; i <= hubSegs; i++) {
      const angle = (i * 2 * Math.PI) / hubSegs;
      hubPtIds.push(
        cartesianPoint(lines, {
          x: r * Math.cos(angle),
          y: y,
          z: r * Math.sin(angle),
        }),
      );
    }
    hubCircleIds.push(polyline(lines, hubPtIds));
  }

  // ── Stator vane sections (if stator is enabled) ──
  const statorPolylineIds: string[][] = [];

  if (stator?.enabled) {
    const diamM = params.diameter / 1000;
    const hubR = (diamM * params.hubRatio) / 2;
    const tipR = diamM / 2;
    const span = tipR - hubR;
    const statorChordM = stator.chord / 1000;
    const axialOff = statorAxialOffset(params, stator);

    const statorStations = 10;
    const statorProfPts = 4; // simple flat plate sections

    for (let v = 0; v < stator.bladeCount; v++) {
      const vaneAngle = (v * 2 * Math.PI) / stator.bladeCount;
      const cosV = Math.cos(vaneAngle);
      const sinV = Math.sin(vaneAngle);

      const vanePolylines: string[] = [];

      for (let s = 0; s <= statorStations; s++) {
        const rNorm = s / statorStations;
        const r = hubR + rNorm * span;
        const localChord = statorChordM * Math.max(1 - (stator.taper / 100) * rNorm, 0.1);
        const swirlAngle = Math.atan2(3.0 * (1 - rNorm * 0.5), 5.0);
        const sweepOff = (stator.sweep / 100) * localChord * 0.5 * rNorm;

        const ptIds: string[] = [];
        // Simple plate: leading edge to trailing edge
        for (let c = 0; c <= statorProfPts; c++) {
          const chordFrac = c / statorProfPts;
          const xChord = (chordFrac - 0.5) * localChord;
          const tangent = xChord * Math.cos(swirlAngle);
          const axial = xChord * Math.sin(swirlAngle) + axialOff + sweepOff;

          // Rotate around Y axis for this vane
          const rx = tangent * cosV - r * sinV;
          const rz = tangent * sinV + r * cosV;
          ptIds.push(cartesianPoint(lines, { x: rx, y: axial, z: rz }));
        }
        vanePolylines.push(polyline(lines, ptIds));
      }

      statorPolylineIds.push(vanePolylines);
    }
  }

  // ── Geometric context ──
  const originId = cartesianPoint(lines, { x: 0, y: 0, z: 0 });
  const zDirId = direction(lines, 0, 0, 1);
  const xDirId = direction(lines, 1, 0, 0);
  const axisId = axis2_3d(lines, originId, zDirId, xDirId);

  // Collect all geometric items for the shape representation
  const allItems = [
    axisId,
    ...sectionPolylineIds.flat(),
    ...hubCircleIds,
    ...statorPolylineIds.flat(),
  ];

  const shapeRepId = nextId();
  lines.push(
    `${shapeRepId}=SHAPE_REPRESENTATION('',(${allItems.join(',')}),${nextId()});`,
  );

  // Geometric context entity (referenced by shape_representation)
  const ctxId = `#${eid}`;
  lines[lines.length - 1] = lines[lines.length - 1].replace(
    new RegExp(`${ctxId}\\)`),
    `${ctxId})`,
  );

  // Build the full STEP file
  const header = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Fan Design Export - ${params.bladeCount} blade ${params.diameter}mm fan'),'2;1');
FILE_NAME('fan_d${params.diameter}_b${params.bladeCount}_p${params.pitchAngle}.step','${now}',('Fan Designer'),(''),'',' ','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;`;

  // Product structure
  const prodLines: string[] = [];
  const appCtxId = nextId();
  prodLines.push(`${appCtxId}=APPLICATION_CONTEXT('core data for automotive mechanical design processes');`);
  const appProtoId = nextId();
  prodLines.push(`${appProtoId}=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${appCtxId});`);
  const prodCtxId = nextId();
  prodLines.push(`${prodCtxId}=PRODUCT_CONTEXT('',${appCtxId},'mechanical');`);
  const prodId = nextId();
  prodLines.push(`${prodId}=PRODUCT('Fan','Fan D=${params.diameter}mm B=${params.bladeCount} P=${params.pitchAngle}deg','',(${prodCtxId}));`);
  const pdfId = nextId();
  prodLines.push(`${pdfId}=PRODUCT_DEFINITION_FORMATION('','',${prodId});`);
  const pdCtxId = nextId();
  prodLines.push(`${pdCtxId}=PRODUCT_DEFINITION_CONTEXT('part definition',${appCtxId},'design');`);
  const pdId = nextId();
  prodLines.push(`${pdId}=PRODUCT_DEFINITION('design','',${pdfId},${pdCtxId});`);
  const pdsId = nextId();
  prodLines.push(`${pdsId}=PRODUCT_DEFINITION_SHAPE('','',${pdId});`);

  // Geometric context
  const lenUnitId = nextId();
  prodLines.push(`${lenUnitId}=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));`);
  const angUnitId = nextId();
  prodLines.push(`${angUnitId}=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));`);
  const solUnitId = nextId();
  prodLines.push(`${solUnitId}=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());`);
  const uncertId = nextId();
  prodLines.push(`${uncertId}=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${lenUnitId},'distance_accuracy_value','confusion accuracy');`);
  const geomCtxId = nextId();
  prodLines.push(`${geomCtxId}=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertId})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${lenUnitId},${angUnitId},${solUnitId})) REPRESENTATION_CONTEXT('Context3D','3D Context with 1.e-7 Tolerance'));`);

  // Shape representation referencing all geometry
  const shRepId = nextId();
  prodLines.push(`${shRepId}=SHAPE_REPRESENTATION('',(${allItems.join(',')}),${geomCtxId});`);
  const sdrId = nextId();
  prodLines.push(`${sdrId}=SHAPE_DEFINITION_REPRESENTATION(${pdsId},${shRepId});`);

  const footer = `ENDSEC;
END-ISO-10303-21;`;

  // Combine: header + geometry entities + product structure + footer
  return [header, ...lines, ...prodLines, footer].join('\n');
}
