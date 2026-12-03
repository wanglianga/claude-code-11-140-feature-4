// Core domain types for the voxel tunnel studio.
//
// Coordinate semantics (authoritative):
//   * Work domain edge length S ∈ {32, 64, 128}; the integer cell coordinates
//     are x,y,z ∈ [-S/2, S/2)  (half-open, so S=128 gives -64..63).
//   * Cell (x, y, z) denotes the unit cube [x, x+1) × [y, y+1) × [z, z+1).
//     Its centre is therefore (x+0.5, y+0.5, z+0.5).
//   * Material id 0 means empty; ids >= 1 index the project material table and
//     carry an opaque RGB colour.

export type DomainSize = 32 | 64 | 128;

export const DOMAIN_SIZES: readonly DomainSize[] = [32, 64, 128];

export interface Vec3 {
  0: number;
  1: number;
  2: number;
}

export type Coord3 = [number, number, number];

export interface MaterialDef {
  id: number;
  name: string;
  /** Opaque sRGB colour, components 0..255. */
  rgb: [number, number, number];
}

/** A picked voxel result from a camera ray. */
export interface PickResult {
  /** First solid cell hit, or null when the ray never meets a solid cell. */
  cell: Coord3 | null;
  /**
   * Outward normal of the hit cell's entry face — points back towards the
   * ray origin, i.e. the outer neighbour across that face is cell + normal.
   * When several faces are crossed at the same parameter (edge/corner), the
   * axis is chosen by X > Y > Z priority.
   */
  faceNormal: Coord3 | null;
  /** True when the ray origin itself lies inside a solid cell. */
  originInside: boolean;
  /** The solid cell containing the ray origin when originInside is true. */
  originCell: Coord3 | null;
  /** DDA boundary events / voxel probes performed. */
  probes: number;
  /** Parameter t of the first hit (in ray-direction units). */
  t: number | null;
  /**
   * The coordinate that a single-cell "add" would write to (outer neighbour
   * of the entry face), or null when that neighbour is outside the domain.
   */
  addTarget: Coord3 | null;
  /** Whether addTarget is inside the work domain. */
  addTargetInDomain: boolean;
}

export type SliceAxis = 'x' | 'y' | 'z';

export type ToolId =
  | 'view'
  | 'addCell'
  | 'deleteCell'
  | 'paintCell'
  | 'boxFill'
  | 'boxErase'
  | 'spherePaint'
  | 'sphereErase';

export type EditKind =
  | 'cell-add'
  | 'cell-delete'
  | 'cell-paint'
  | 'box-fill'
  | 'box-erase'
  | 'sphere-paint'
  | 'sphere-erase'
  | 'scenario';

/** Selection remembered across undo/redo (the last picked coordinate). */
export interface Selection {
  cell: Coord3;
  faceNormal?: Coord3 | null;
  /** Material that was active when the selection was made. */
  materialId?: number;
}

/** Compact per-cell change: canonical dense key + old/new material ids. */
export interface CellChange {
  /** Canonical key ((x+O)*S + (y+O))*S + (z+O), O = S/2. */
  k: number;
  from: number;
  to: number;
}

export interface Diff {
  changes: CellChange[];
  /** Number of cells 0 -> nonzero (occupancy added). */
  added: number;
  /** Number of cells nonzero -> 0 (occupancy removed). */
  removed: number;
  /** Number of cells whose nonzero material id changed. */
  recolored: number;
  /** Cells examined by the brush/box traversal (real visit count). */
  visited: number;
  /** Candidate cells rejected because they fall outside the domain. */
  outOfDomain: number;
}

export interface HistoryEntry {
  id: number;
  label: string;
  kind: EditKind;
  diff: Diff;
  selectionBefore: Selection | null;
  selectionAfter: Selection | null;
  /** Monotonic project version this entry was committed at. */
  version: number;
  timestamp: number;
}

/** Serialised octree node: `{ l: mat }` uniform leaf or `{ c: [8 nodes] }`. */
export type SerialNode = { l: number } | { c: SerialNode[] };

/** 虚构构建规则支撑方案的状态（与 React 无关，可持久化）。 */
export type SupportPlanStatus =
  | 'idle' // 从未生成
  | 'generating' // 生成中（异步分片搜索）
  | 'valid' // 通过承托 + 可拆全部规则
  | 'failed' // 预算内未找到完整方案（不宣称证明不存在）
  | 'stale' // 源/平台/预算变化，旧方案待重算
  | 'confirmed'; // 作者已确认（确认只锁定临时支撑，不改源模型）

/** 持久化用的支撑方案快照（纯数据，可进 ProjectDoc / JSON）。 */
export interface SerializedSupportPlan {
  /** 虚构规则标识：明确不是真实打印工艺认证。 */
  ruleTag: 'fictional-build-rules-v1';
  platformZ0: number;
  budget: number;
  strategy: 'direct' | 'shared';
  status: SupportPlanStatus;
  /** 支撑格坐标（仅原空格、工作域内、z >= z0）。 */
  supportCells: Coord3[];
  /** 生成时源体积的 FNV 校验和，用于重开后判定是否 stale。 */
  sourceChecksum: number;
  /** 初始检测到的悬空模型格。 */
  hangingCells: Coord3[];
  /** 与模型六邻接触的支撑格。 */
  contactCells: Coord3[];
  /** 不可拆（封在模型内部）的支撑格；合格方案中必须为空。 */
  trappedCells: Coord3[];
  /** 失败/未满足原因（status=failed 时）。 */
  reasonCode: 'ok' | 'budget-exhausted' | 'non-removable' | 'model-below-platform' | 'no-domain-room';
  reason: string;
  /** 搜索覆盖证据：证明搜过哪里，而非证明无解。 */
  coverage: {
    levelsProcessed: number;
    candidatePositionsEvaluated: number;
    demandsResolved: number;
    demandsTotal: number;
    iterations: number;
    partialSupport: Coord3[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDoc {
  format: 'voxel-tunnel-project';
  formatVersion: 1;
  id: string;
  name: string;
  domain: {
    size: DomainSize;
    coordinateOrigin: Coord3;
    coordinateConvention: string;
  };
  materials: MaterialDef[];
  volume: {
    encoding: 'octree-v1';
    root: SerialNode;
  };
  /** 可选的虚构构建规则支撑方案（旧文件无此字段，按无方案处理）。 */
  support?: SerializedSupportPlan;
  /** FNV-1a-ish checksum over all S^3 material bytes in canonical key order. */
  checksum: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
