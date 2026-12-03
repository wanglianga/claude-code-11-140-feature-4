import type { Coord3, SliceAxis, ToolId } from '../core/types';

/**
 * Pure builders for interactive overlay geometry (hover cell, entry face,
 * add-target, drag box, sphere brush, section plane, fictional-rule supports).
 * All coordinates are the same integer cell/world space as the volume.
 */

export interface OverlayPart {
  positions: Float32Array;
  mode: 'lines' | 'triangles';
  /** RGBA 0..1 */
  color: [number, number, number, number];
  /** Draw with depth test enabled (default true). */
  depthTest?: boolean;
}

/** 虚构构建规则支撑的可视化状态（只画真实方案格，绝不按遮挡推断支撑）。 */
export interface SupportOverlay {
  platformZ0: number;
  size: number;
  /** 已生成的支撑格。 */
  supportCells: Coord3[];
  /** 与模型接触的支撑格（叠加描边）。 */
  contactCells: Coord3[];
  /** 不可拆支撑格（红色警示）。 */
  trappedCells: Coord3[];
  /** 当前检测到的悬空模型格（黄色描边）。 */
  hangingCells: Coord3[];
  /** 作者点击的悬空格逐层承托路径（绿色高亮）。 */
  pathCells: Coord3[];
  /** 分层预览当前层（仅高亮该层支撑/模型，-1 表示不限制）。 */
  previewLayer: number;
}

export interface OverlayState {
  hitCell?: Coord3 | null;
  hitFace?: Coord3 | null;
  addTarget?: Coord3 | null;
  addTargetValid?: boolean;
  tool?: ToolId;
  box?: { lo: Coord3; hi: Coord3 } | null;
  sphere?: { center: Coord3; radius: number } | null;
  sectionPlane?: { axis: SliceAxis; layer: number; size: number } | null;
  support?: SupportOverlay | null;
}

function pushSeg(out: number[], a: Coord3, b: Coord3): void {
  out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
}

/** 12 edges of the unit cell whose min corner is `c`. */
export function unitCellEdges(c: Coord3): Float32Array {
  const [x, y, z] = c;
  const p = (dx: number, dy: number, dz: number): Coord3 => [x + dx, y + dy, z + dz];
  const out: number[] = [];
  const corners: Coord3[] = [
    p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0),
    p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1),
  ];
  const edges: Array<[number, number]> = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (const [a, b] of edges) pushSeg(out, corners[a], corners[b]);
  return new Float32Array(out);
}

/** 12 edges of an arbitrary axis-aligned box with min corner `lo` and max `hi`. */
export function boxEdges(lo: Coord3, hi: Coord3): Float32Array {
  const corners: Coord3[] = [
    [lo[0], lo[1], lo[2]],
    [hi[0], lo[1], lo[2]],
    [hi[0], hi[1], lo[2]],
    [lo[0], hi[1], lo[2]],
    [lo[0], lo[1], hi[2]],
    [hi[0], lo[1], hi[2]],
    [hi[0], hi[1], hi[2]],
    [lo[0], hi[1], hi[2]],
  ];
  const out: number[] = [];
  const edges: Array<[number, number]> = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (const [a, b] of edges) pushSeg(out, corners[a], corners[b]);
  return new Float32Array(out);
}

/** Filled quad (two triangles, 6 vertices) for the face of `cell` with normal `n`. */
export function cellFaceQuad(cell: Coord3, n: Coord3): Float32Array {
  const [x, y, z] = cell;
  // Face corner templates keyed by normal axis/sign (same convention as geometry).
  let corners: Coord3[];
  if (n[0] === 1) corners = [[x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]];
  else if (n[0] === -1) corners = [[x, y, z], [x, y, z + 1], [x, y + 1, z + 1], [x, y + 1, z]];
  else if (n[1] === 1) corners = [[x, y + 1, z], [x, y + 1, z + 1], [x + 1, y + 1, z + 1], [x + 1, y + 1, z]];
  else if (n[1] === -1) corners = [[x, y, z], [x + 1, y, z], [x + 1, y, z + 1], [x, y, z + 1]];
  else if (n[2] === 1) corners = [[x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1]];
  else corners = [[x, y, z], [x, y + 1, z], [x + 1, y + 1, z], [x + 1, y, z]];
  const tri = [corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]];
  const out: number[] = [];
  for (const c of tri) out.push(c[0], c[1], c[2]);
  return new Float32Array(out);
}

/** Three wire circles (XY / XZ / YZ planes) around a sphere centre. */
export function sphereWire(center: Coord3, radius: number, segments = 28): Float32Array {
  const out: number[] = [];
  const [cx, cy, cz] = center;
  const circle = (plane: 'xy' | 'xz' | 'yz'): void => {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const pt = (a: number): Coord3 => {
        const c = Math.cos(a) * radius;
        const s = Math.sin(a) * radius;
        if (plane === 'xy') return [cx + c, cy + s, cz];
        if (plane === 'xz') return [cx + c, cy, cz + s];
        return [cx, cy + c, cz + s];
      };
      pushSeg(out, pt(a0), pt(a1));
    }
  };
  circle('xy');
  circle('xz');
  circle('yz');
  return new Float32Array(out);
}

/** Translucent section plane quad + border at the slice layer (cell centre). */
export function sectionPlaneParts(
  axis: SliceAxis,
  layer: number,
  size: number,
): OverlayPart[] {
  const O = size / 2;
  const p = layer + 0.5;
  let quad: Float32Array;
  let border: Float32Array;
  if (axis === 'y') {
    // Plane y = p, spans x,z ∈ [-O,O].
    const c: Coord3[] = [
      [-O, p, -O], [O, p, -O], [O, p, O], [-O, p, O],
    ];
    quad = triQuad(c);
    border = boxEdges([-O, p - 0.001, -O], [O, p + 0.001, O]);
  } else if (axis === 'z') {
    const c: Coord3[] = [
      [-O, -O, p], [O, -O, p], [O, O, p], [-O, O, p],
    ];
    quad = triQuad(c);
    border = boxEdges([-O, -O, p - 0.001], [O, O, p + 0.001]);
  } else {
    const c: Coord3[] = [
      [p, -O, -O], [p, O, -O], [p, O, O], [p, -O, O],
    ];
    quad = triQuad(c);
    border = boxEdges([p - 0.001, -O, -O], [p + 0.001, O, O]);
  }
  return [
    { positions: quad, mode: 'triangles', color: [0.35, 0.85, 1.0, 0.1], depthTest: true },
    { positions: border, mode: 'lines', color: [0.45, 0.9, 1.0, 0.55], depthTest: true },
  ];
}

function triQuad(c: Coord3[]): Float32Array {
  const tri = [c[0], c[1], c[2], c[0], c[2], c[3]];
  const out: number[] = [];
  for (const v of tri) out.push(v[0], v[1], v[2]);
  return new Float32Array(out);
}

const COLORS: Record<string, [number, number, number, number]> = {
  hitAdd: [0.45, 1.0, 0.55, 0.95],
  hitDelete: [1.0, 0.42, 0.42, 0.95],
  hitPaint: [1.0, 0.78, 0.25, 0.95],
  faceAdd: [0.45, 1.0, 0.55, 0.38],
  faceDelete: [1.0, 0.35, 0.35, 0.4],
  facePaint: [1.0, 0.78, 0.25, 0.35],
  addTargetOk: [0.5, 1.0, 0.6, 1],
  addTargetBad: [1.0, 0.3, 0.3, 1],
  box: [0.49, 0.83, 0.99, 0.95],
  boxFill: [0.49, 0.83, 0.99, 0.07],
  sphere: [0.99, 0.67, 0.95, 0.95],
  // 虚构支撑配色：青蓝色半透明实体 + 描边；接触模型加亮；不可拆红色；悬空琥珀。
  supportFill: [0.36, 0.78, 1.0, 0.32],
  supportEdge: [0.55, 0.88, 1.0, 0.95],
  supportContact: [1.0, 0.85, 0.4, 1.0],
  supportTrapped: [1.0, 0.32, 0.32, 1.0],
  supportHanging: [1.0, 0.78, 0.25, 0.95],
  supportPath: [0.4, 1.0, 0.55, 1.0],
  platform: [0.62, 0.7, 0.85, 0.16],
  platformEdge: [0.7, 0.78, 0.92, 0.5],
};

/** 6 面 12 三角形的实心单位立方体（用于半透明支撑实体，而非只画线框）。 */
export function unitCubeTriangles(c: Coord3, inset = 0.0): Float32Array {
  const [x0, y0, z0] = [c[0] + inset, c[1] + inset, c[2] + inset];
  const [x1, y1, z1] = [c[0] + 1 - inset, c[1] + 1 - inset, c[2] + 1 - inset];
  const v: Coord3[] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  // 与 geometry.ts 一致的 6 面顶点序（每面两三角形）。
  const faces: Array<[number, number, number, number]> = [
    [1, 2, 6, 5], // +X
    [0, 4, 7, 3], // -X
    [3, 7, 6, 2], // +Y
    [0, 1, 5, 4], // -Y
    [4, 5, 6, 7], // +Z
    [0, 3, 2, 1], // -Z
  ];
  const out: number[] = [];
  for (const [a, b, cc, d] of faces) {
    for (const idx of [a, b, cc, a, cc, d]) out.push(v[idx][0], v[idx][1], v[idx][2]);
  }
  return new Float32Array(out);
}

function mergeEdges(cells: Coord3[]): Float32Array {
  const out: number[] = [];
  for (const c of cells) {
    const e = unitCellEdges(c);
    for (const n of e) out.push(n);
  }
  return new Float32Array(out);
}

function mergeCubes(cells: Coord3[], inset: number): Float32Array {
  const out: number[] = [];
  for (const c of cells) {
    const t = unitCubeTriangles(c, inset);
    for (const n of t) out.push(n);
  }
  return new Float32Array(out);
}

/** 平台层平面（工作域大小，z0 层底面位置），半透明 + 边框。 */
function platformParts(z0: number, size: number): OverlayPart[] {
  const O = size / 2;
  const p = z0;
  const quad = triQuad([
    [-O, -O, p],
    [O, -O, p],
    [O, O, p],
    [-O, O, p],
  ]);
  return [
    { positions: quad, mode: 'triangles', color: COLORS.platform, depthTest: true },
    { positions: boxEdges([-O, -O, p - 0.002], [O, O, p + 0.002]), mode: 'lines', color: COLORS.platformEdge, depthTest: true },
  ];
}

/** 构造虚构支撑的全部叠加部件（实体盒 + 分类描边 + 平台 + 承托路径）。 */
export function buildSupportParts(s: SupportOverlay): OverlayPart[] {
  const parts: OverlayPart[] = platformParts(s.platformZ0, s.size);

  // 分层预览：只画当前层（previewLayer<0 表示显示全部层）。
  const inPreview = (c: Coord3): boolean => s.previewLayer < 0 || c[2] === s.previewLayer;
  const shown = s.supportCells.filter(inPreview);
  const contactSet = new Set(s.contactCells.map((c) => c.join(',')));
  const trappedSet = new Set(s.trappedCells.map((c) => c.join(',')));

  if (shown.length > 0) {
    // 半透明实体：证明这些是真实存在的方案格，不是被模型遮住就当支撑。
    parts.push({ positions: mergeCubes(shown, 0.04), mode: 'triangles', color: COLORS.supportFill, depthTest: true });
    parts.push({ positions: mergeEdges(shown), mode: 'lines', color: COLORS.supportEdge, depthTest: true });
  }

  const contacts = shown.filter((c) => contactSet.has(c.join(',')) && !trappedSet.has(c.join(',')));
  if (contacts.length > 0) {
    parts.push({ positions: mergeEdges(contacts), mode: 'lines', color: COLORS.supportContact, depthTest: true });
  }
  const trapped = s.trappedCells.filter(inPreview);
  if (trapped.length > 0) {
    parts.push({ positions: mergeCubes(trapped, 0.02), mode: 'triangles', color: [1.0, 0.25, 0.25, 0.4], depthTest: true });
    parts.push({ positions: mergeEdges(trapped), mode: 'lines', color: COLORS.supportTrapped, depthTest: true });
  }
  const hanging = s.hangingCells.filter(inPreview);
  if (hanging.length > 0) {
    parts.push({ positions: mergeEdges(hanging), mode: 'lines', color: COLORS.supportHanging, depthTest: true });
  }
  const path = s.pathCells.filter(inPreview);
  if (path.length > 0) {
    parts.push({ positions: mergeEdges(path), mode: 'lines', color: COLORS.supportPath, depthTest: true });
  }
  return parts;
}

/** Build the full overlay part list from the current interaction state. */
export function buildOverlayParts(o: OverlayState): OverlayPart[] {
  const parts: OverlayPart[] = [];

  if (o.support) {
    parts.push(...buildSupportParts(o.support));
  }

  if (o.sectionPlane) {
    parts.push(...sectionPlaneParts(o.sectionPlane.axis, o.sectionPlane.layer, o.sectionPlane.size));
  }

  if (o.box) {
    parts.push({ positions: triQuad([
      [o.box.lo[0], o.box.lo[1], o.box.lo[2]],
      [o.box.hi[0], o.box.lo[1], o.box.lo[2]],
      [o.box.hi[0], o.box.hi[1], o.box.lo[2]],
      [o.box.lo[0], o.box.hi[1], o.box.lo[2]],
    ]), mode: 'triangles', color: COLORS.boxFill });
    // The translucent fill above is only the bottom face; add a full box fill
    // via 6 quads is unnecessary — wireframe carries the volume.
    parts.push({ positions: boxEdges(o.box.lo, o.box.hi), mode: 'lines', color: COLORS.box });
  }

  if (o.sphere) {
    parts.push({
      positions: sphereWire(o.sphere.center, o.sphere.radius),
      mode: 'lines',
      color: COLORS.sphere,
    });
  }

  if (o.hitCell) {
    const tool = o.tool;
    const edgeColor =
      tool === 'deleteCell' || tool === 'boxErase' || tool === 'sphereErase'
        ? COLORS.hitDelete
        : tool === 'paintCell'
          ? COLORS.hitPaint
          : COLORS.hitAdd;
    parts.push({ positions: unitCellEdges(o.hitCell), mode: 'lines', color: [...edgeColor] });
    if (o.hitFace) {
      const faceColor =
        tool === 'deleteCell' || tool === 'boxErase' || tool === 'sphereErase'
          ? COLORS.faceDelete
          : tool === 'paintCell'
            ? COLORS.facePaint
            : COLORS.faceAdd;
      parts.push({
        positions: cellFaceQuad(o.hitCell, o.hitFace),
        mode: 'triangles',
        color: [...faceColor],
      });
    }
  }

  if (o.addTarget && o.tool === 'addCell') {
    parts.push({
      positions: unitCellEdges(o.addTarget),
      mode: 'lines',
      color: o.addTargetValid ? [...COLORS.addTargetOk] : [...COLORS.addTargetBad],
    });
  }

  return parts;
}
