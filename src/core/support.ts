import { coordOfKey, inDomain, keyOf, keyOfTuple } from './coords';
import type { OctreeVolume } from './octree';
import type { Coord3, SerializedSupportPlan, SupportPlanStatus } from './types';

/**
 * Fictional build-rule support design (教学逐层构建器).
 *
 * 重要边界：本模块实现的是一套**明确虚构的构建规则**，用于教学演示悬空部位的
 * 临时支撑设计与可拆性检查，**不宣称、不暗示任何真实 3D 打印工艺认证或物理
 * 可行性结论**。所有结论仅在下列整数格规则下成立。
 *
 * 规则（权威定义，全部为整数格语义）：
 *  R1 平台：作者给定整数平台高度 z0；模型不得有任何格的 z < z0，否则方案非法。
 *  R2 天然承托：位于 z = z0 层的格（模型格或支撑格）由平台天然承托。
 *  R3 逐层承托：z > z0 的每个模型格或支撑格，必须在 z-1 层存在一个非空格
 *     （模型或支撑），其水平坐标与它相同或仅沿 X/Y 移动一格，即
 *     |dx| + |dy| <= 1。只降一层，不允许跨两层，也不允许斜跨两轴。
 *  R4 支撑放置：支撑只能放在原本为空的格；必须位于工作域内且 z >= z0；
 *     所有支撑链最终必须落到平台；源模型的任何格都不得被删除或占用。
 *  R5 预算：支撑格总数不得超过作者给定的最大支撑格数（预算）。允许非最优方案，
 *     但不允许只支撑部分模型就标记合格；预算内未找到时必须保留失败原因与搜索
 *     覆盖证据，不得谎称已证明不存在解。
 *  R6 可拆性：模型格视为不可穿越；空气格与拟建支撑位置视为可移除空间。每个
 *     支撑格必须能仅沿六邻方向、经可移除空间到达工作域边界（z0 层下方是平台，
 *     不是出口）；否则它是封在模型内部的不可拆支撑，含该格的方案必须排除。
 */

export const SUPPORT_RULE_TAG = 'fictional-build-rules-v1';
export const SUPPORT_RULE_NOTICE =
  '虚构构建规则（教学演示）：非真实 3D 打印工艺认证，结论仅在本模块整数格承托/可拆规则下成立。';

export type SupportStrategy = 'direct' | 'shared';

export type SupportReasonCode =
  | 'ok'
  | 'budget-exhausted'
  | 'non-removable'
  | 'model-below-platform'
  | 'no-domain-room';

export interface SupportViolation {
  cell: Coord3;
  code: 'below-platform' | 'occupied-source' | 'out-of-domain' | 'unsupported' | 'non-removable';
  message: string;
}

export interface SearchCoverage {
  levelsProcessed: number;
  candidatePositionsEvaluated: number;
  demandsResolved: number;
  demandsTotal: number;
  iterations: number;
  /** 失败时已经放下的部分支撑（绝不能凭它宣称合格）。 */
  partialSupport: Coord3[];
}

export interface SupportReport {
  ok: boolean;
  status: Extract<SupportPlanStatus, 'valid' | 'failed'>;
  strategy: SupportStrategy;
  platformZ0: number;
  budget: number;
  supportCells: Coord3[];
  hangingCells: Coord3[];
  contactCells: Coord3[];
  trappedCells: Coord3[];
  violations: SupportViolation[];
  reasonCode: SupportReasonCode;
  reason: string;
  coverage: SearchCoverage;
}

/** 逐层清单中的一层（模型与支撑分开列出）。 */
export interface SupportLayer {
  z: number;
  model: Coord3[];
  support: Coord3[];
}

export interface SupportManifest {
  ruleTag: 'fictional-build-rules-v1';
  notice: string;
  domainSize: number;
  platformZ0: number;
  budget: number;
  strategy: SupportStrategy;
  sourceChecksum: number;
  generatedAt: string;
  layers: SupportLayer[];
  modelCellCount: number;
  supportCellCount: number;
}

// ---------------------------------------------------------------------------
// 基础查询
// ---------------------------------------------------------------------------

const NEIGHBOR6: ReadonlyArray<Coord3> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * 规则 R3 的正下层候选（十字 5 邻域）：z-1 层，水平坐标相同或仅沿 X/Y 单轴
 * 移动一格，即 |dx|+|dy| <= 1。两轴同时偏移的对角格 (±1,±1) 属于“斜跨两轴”，
 * 规则明确禁止，故只有 5 个候选而非 9 个；且只降一层，不允许跨两层。
 */
export function belowCandidates(x: number, y: number, z: number): Coord3[] {
  return [
    [x, y, z - 1],
    [x + 1, y, z - 1],
    [x - 1, y, z - 1],
    [x, y + 1, z - 1],
    [x, y - 1, z - 1],
  ];
}

/** 水平十字 5 邻域偏移（不含 z 变化），用于同层覆盖与接触判定。 */
export const CROSS5_XY: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** 展开八叉树均匀叶，得到全部模型占用格。 */
export function collectModelCells(vol: OctreeVolume): Coord3[] {
  const out: Coord3[] = [];
  vol.forEachSolidLeaf((leaf) => {
    const { x, y, z, size: s } = leaf;
    for (let i = 0; i < s; i++) {
      for (let j = 0; j < s; j++) {
        for (let k = 0; k < s; k++) out.push([x + i, y + j, z + k]);
      }
    }
  });
  return out;
}

/** R1：返回所有低于平台的模型格。 */
export function findCellsBelowPlatform(vol: OctreeVolume, z0: number): Coord3[] {
  const bad: Coord3[] = [];
  for (const c of collectModelCells(vol)) {
    if (c[2] < z0) bad.push(c);
  }
  return bad;
}

export function keySet(size: number, cells: Iterable<Coord3>): Set<number> {
  const s = new Set<number>();
  for (const c of cells) s.add(keyOfTuple(size, c));
  return s;
}

/**
 * 悬空模型格：z > z0 且正下层（R3 的 9 候选）找不到任何模型格。
 * 平台层格天然承托，不算悬空。
 */
export function findHangingCells(vol: OctreeVolume, z0: number): Coord3[] {
  const hanging: Coord3[] = [];
  for (const c of collectModelCells(vol)) {
    if (c[2] <= z0) continue;
    const borne = belowCandidates(c[0], c[1], c[2]).some((n) => vol.get(n[0], n[1], n[2]) !== 0);
    if (!borne) hanging.push([c[0], c[1], c[2]]);
  }
  return hanging;
}

/**
 * 与模型接触的支撑格：满足以下任一即计入
 *  1) 直接承托关系——某模型格在它上一层且水平 |dx|+|dy|<=1（规则 R3 十字邻域）；
 *  2) 六邻面接触（含侧面/顶面相邻的模型格）。
 */
export function findContactCells(size: number, modelKeys: Set<number>, support: Coord3[]): Coord3[] {
  const contacts: Coord3[] = [];
  for (const c of support) {
    let touches = NEIGHBOR6.some((d) => modelKeys.has(keyOf(size, c[0] + d[0], c[1] + d[1], c[2] + d[2])));
    if (!touches) {
      // R3 承托接触：上一层十字水平邻域内存在模型格。
      for (const [dx, dy] of CROSS5_XY) {
        if (modelKeys.has(keyOf(size, c[0] + dx, c[1] + dy, c[2] + 1))) {
          touches = true;
          break;
        }
      }
    }
    if (touches) contacts.push([c[0], c[1], c[2]]);
  }
  return contacts;
}

// ---------------------------------------------------------------------------
// R6 可拆性：从工作域边界（平台面除外）在可移除空间内洪水填充
// ---------------------------------------------------------------------------

export interface RemovabilityResult {
  /** 无法经可移除空间到达边界的支撑格（封在模型内部）。 */
  trapped: Coord3[];
  /** 可达边界的支撑格。 */
  reachable: Coord3[];
  /** 所有被洪水填充到达的可移除格 key（供 UI 高亮逃生通道）。 */
  reachableKeys: Set<number>;
}

/**
 * 模型格不可穿越；空气与支撑格可移除。平台层 z0 之下不是出口（平台本身挡住
 * 向下的路），因此洪水填充的域是 z ∈ [z0, zMax] 的工作域长方体，种子是其
 * x/y 四个侧面与顶面上的可移除格。
 */
export function computeRemovability(
  size: number,
  modelKeys: Set<number>,
  supportKeys: Set<number>,
  z0: number,
): RemovabilityResult {
  const lo = -size / 2;
  const hi = size / 2 - 1;
  const passable = (x: number, y: number, z: number): boolean => {
    if (!inDomain(size, x, y, z) || z < z0) return false;
    return !modelKeys.has(keyOf(size, x, y, z)); // 空气或支撑
  };

  const reachableKeys = new Set<number>();
  const queue: Coord3[] = [];
  const seed = (x: number, y: number, z: number): void => {
    if (!passable(x, y, z)) return;
    const k = keyOf(size, x, y, z);
    if (!reachableKeys.has(k)) {
      reachableKeys.add(k);
      queue.push([x, y, z]);
    }
  };

  // 四个侧面 + 顶面的全部可移除格作为边界种子（z0 底面是平台，不做种子）。
  for (let z = z0; z <= hi; z++) {
    for (let a = lo; a <= hi; a++) {
      seed(lo, a, z);
      seed(hi, a, z);
      seed(a, lo, z);
      seed(a, hi, z);
    }
  }
  for (let x = lo; x <= hi; x++) {
    for (let y = lo; y <= hi; y++) seed(x, y, hi);
  }

  let head = 0;
  while (head < queue.length) {
    const [x, y, z] = queue[head++];
    for (const d of NEIGHBOR6) {
      const nx = x + d[0];
      const ny = y + d[1];
      const nz = z + d[2];
      if (!passable(nx, ny, nz)) continue;
      const k = keyOf(size, nx, ny, nz);
      if (reachableKeys.has(k)) continue;
      reachableKeys.add(k);
      queue.push([nx, ny, nz]);
    }
  }

  const trapped: Coord3[] = [];
  const reachable: Coord3[] = [];
  for (const k of supportKeys) {
    const c = coordOfKey(size, k);
    if (reachableKeys.has(k)) reachable.push(c);
    else trapped.push(c);
  }
  return { trapped, reachable, reachableKeys };
}

// ---------------------------------------------------------------------------
// 独立校验：放置合法性 + R1/R3 逐层承托 + R6 可拆性
// ---------------------------------------------------------------------------

export interface PlanValidation {
  ok: boolean;
  violations: SupportViolation[];
  unsupported: Coord3[];
  trappedCells: Coord3[];
  contactCells: Coord3[];
  hangingCells: Coord3[];
}

export function validatePlan(vol: OctreeVolume, supportCells: Coord3[], z0: number): PlanValidation {
  const size = vol.size;
  const violations: SupportViolation[] = [];
  const modelKeys = keySet(size, collectModelCells(vol));
  const supportKeys = keySet(size, supportCells);

  // R1：模型不得低于平台。
  for (const k of modelKeys) {
    const [x, y, z] = coordOfKey(size, k);
    if (z < z0) {
      violations.push({
        cell: [x, y, z],
        code: 'below-platform',
        message: `模型格 (${x}, ${y}, ${z}) 低于平台 z0=${z0}`,
      });
    }
  }

  // R4：支撑只能在原空格、工作域内、不低于平台。
  for (const c of supportCells) {
    const [x, y, z] = c;
    if (!inDomain(size, x, y, z)) {
      violations.push({ cell: [x, y, z], code: 'out-of-domain', message: `支撑格 (${x}, ${y}, ${z}) 超出工作域` });
    } else if (z < z0) {
      violations.push({ cell: [x, y, z], code: 'below-platform', message: `支撑格 (${x}, ${y}, ${z}) 低于平台 z0=${z0}` });
    } else if (modelKeys.has(keyOfTuple(size, c))) {
      violations.push({
        cell: [x, y, z],
        code: 'occupied-source',
        message: `支撑格 (${x}, ${y}, ${z}) 占用了源模型格，源模型不得删除或替换`,
      });
    }
  }

  const occupied = (x: number, y: number, z: number): boolean =>
    modelKeys.has(keyOf(size, x, y, z)) || supportKeys.has(keyOf(size, x, y, z));

  // R3：z0 以上每个模型格/支撑格都必须在正下层 9 候选内找到非空格。
  const unsupported: Coord3[] = [];
  const checkBearing = (c: Coord3): void => {
    const [x, y, z] = c;
    if (z <= z0) return; // R2 平台层天然承托
    const borne = belowCandidates(x, y, z).some(
      (n) => inDomain(size, n[0], n[1], n[2]) && occupied(n[0], n[1], n[2]),
    );
    if (!borne) {
      unsupported.push([x, y, z]);
      violations.push({
        cell: [x, y, z],
        code: 'unsupported',
        message: `格 (${x}, ${y}, ${z}) 在 z-1=${z - 1} 层找不到 |dx|+|dy|<=1 的非空承托格`,
      });
    }
  };
  for (const k of modelKeys) checkBearing(coordOfKey(size, k));
  for (const c of supportCells) checkBearing(c);

  // R6：可拆性。
  const rem = computeRemovability(size, modelKeys, supportKeys, z0);
  for (const c of rem.trapped) {
    violations.push({
      cell: c,
      code: 'non-removable',
      message: `支撑格 (${c[0]}, ${c[1]}, ${c[2]}) 被模型封在内部，无法沿六邻可移除空间到达工作域边界`,
    });
  }

  const hangingCells = findHangingCells(vol, z0);
  const contactCells = findContactCells(size, modelKeys, supportCells);

  return {
    ok: violations.length === 0,
    violations,
    unsupported,
    trappedCells: rem.trapped,
    contactCells,
    hangingCells,
  };
}

// ---------------------------------------------------------------------------
// 支撑搜索：层级需求扫描（direct 直柱 / shared 低层共用）
// ---------------------------------------------------------------------------

function manhattanXY(a: Coord3, b: Coord3): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
}

interface LevelSolver {
  levelsProcessed: number;
  candidatePositionsEvaluated: number;
  iterations: number;
}

/**
 * 在某一层把“需要承托的列”合并为尽量少的支撑列。
 * direct：每列独立直柱，不横向合并。
 * shared：贪心集合覆盖，候选覆盖列必须在该层为原空格且位于工作域内。
 * 进入本函数的需求都已剔除“被现有模型格直接承托”的列。
 */
function chooseLevelCovers(
  vol: OctreeVolume,
  required: Coord3[],
  z: number,
  strategy: SupportStrategy,
  solver: LevelSolver,
): Coord3[] {
  const size = vol.size;
  const unique = new Map<string, Coord3>();
  for (const r of required) unique.set(`${r[0]},${r[1]}`, r);
  const remaining = [...unique.values()];

  const freeAndInDomain = (x: number, y: number): boolean =>
    inDomain(size, x, y, z) && vol.get(x, y, z) === 0;

  const covers: Coord3[] = [];
  while (remaining.length > 0) {
    solver.iterations++;
    const anchor = remaining[0];

    if (strategy === 'direct') {
      // 直柱：只能落在本列；出域调用方会在复验时定位，此处跳过不放置。
      if (freeAndInDomain(anchor[0], anchor[1])) covers.push([anchor[0], anchor[1], z]);
      remaining.shift();
      continue;
    }

    // shared：在锚点的十字水平邻域（R3 的 5 候选）内选覆盖最多剩余需求的空格列；
    // 等覆盖时偏好距锚点更近（同列 dist=0 优先），让共用柱尽量垂直落地。
    let best: Coord3 | null = null;
    let bestCovered: Coord3[] = [];
    let bestDist = Infinity;
    for (const [dx, dy] of CROSS5_XY) {
      solver.candidatePositionsEvaluated++;
      const cx = anchor[0] + dx;
      const cy = anchor[1] + dy;
      if (!freeAndInDomain(cx, cy)) continue;
      const candidate: Coord3 = [cx, cy, z];
      const covered = remaining.filter((q) => manhattanXY(candidate, q) <= 1);
      const dist = manhattanXY(candidate, anchor);
      if (covered.length > bestCovered.length || (covered.length === bestCovered.length && dist < bestDist)) {
        best = candidate;
        bestCovered = covered;
        bestDist = dist;
      }
    }
    if (!best) {
      // 锚点 3×3 邻域没有任何空列：该需求无法在本层落柱，保留在 remaining 中
      // 并退出，交由上层按未满足需求失败处理（绝不静默丢弃）。
      break;
    }
    covers.push(best);
    for (const q of bestCovered) {
      const idx = remaining.findIndex((r) => r[0] === q[0] && r[1] === q[1]);
      if (idx >= 0) remaining.splice(idx, 1);
    }
  }

  const dedup = new Map<string, Coord3>();
  for (const c of covers) dedup.set(`${c[0]},${c[1]}`, c);
  return [...dedup.values()];
}

export interface PlanOptions {
  strategy?: SupportStrategy;
}

/**
 * 在预算内为全部悬空模型格寻找完整支撑方案。
 * 绝不部分合格：任一需求无法在预算内闭合，返回 failed 并附搜索覆盖证据。
 */
export function planSupport(
  vol: OctreeVolume,
  z0: number,
  budget: number,
  opts: PlanOptions = {},
): SupportReport {
  const strategy: SupportStrategy = opts.strategy ?? 'shared';
  const size = vol.size;
  const base = {
    strategy,
    platformZ0: z0,
    budget,
  };

  const belowPlatform = findCellsBelowPlatform(vol, z0);
  if (belowPlatform.length > 0) {
    return {
      ...base,
      ok: false,
      status: 'failed',
      supportCells: [],
      hangingCells: [],
      contactCells: [],
      trappedCells: [],
      violations: belowPlatform.map((c) => ({
        cell: c,
        code: 'below-platform' as const,
        message: `模型格 (${c[0]}, ${c[1]}, ${c[2]}) 低于平台 z0=${z0}，请先抬高平台或修改模型`,
      })),
      reasonCode: 'model-below-platform',
      reason: `有 ${belowPlatform.length} 个模型格低于平台 z0=${z0}，规则 R1 禁止该配置`,
      coverage: emptyCoverage(0, 0),
    };
  }

  const hanging = findHangingCells(vol, z0);
  const demandsTotal = hanging.length;
  if (demandsTotal === 0) {
    return {
      ...base,
      ok: true,
      status: 'valid',
      supportCells: [],
      hangingCells: [],
      contactCells: [],
      trappedCells: [],
      violations: [],
      reasonCode: 'ok',
      reason: '模型没有悬空格，平台层与模型自身已经逐层承托，无需支撑',
      coverage: emptyCoverage(0, 0),
    };
  }

  // 每层待承托列：h.z-1 层先需要一个支撑列。
  const reqByLevel = new Map<number, Coord3[]>();
  let maxLevel = z0;
  for (const h of hanging) {
    const level = h[2] - 1;
    const arr = reqByLevel.get(level) ?? [];
    arr.push([h[0], h[1], level]);
    reqByLevel.set(level, arr);
    maxLevel = Math.max(maxLevel, level);
  }

  const solver: LevelSolver = { levelsProcessed: 0, candidatePositionsEvaluated: 0, iterations: 0 };
  const placed: Coord3[] = [];
  const placedKeys = new Set<number>();
  let unmet: Coord3 | null = null;

  const place = (c: Coord3): boolean => {
    const k = keyOfTuple(size, c);
    if (placedKeys.has(k)) return true;
    if (placed.length >= budget) return false;
    placedKeys.add(k);
    placed.push([c[0], c[1], c[2]]);
    return true;
  };

  // 自顶层向平台扫描；每层覆盖列成为下一层的新需求（支撑自身也需承托）。
  for (let level = maxLevel; level >= z0; level--) {
    // 剔除已被现有模型格在本层直接承托的需求（9 候选内出现模型格即闭合）。
    const rawReqs = reqByLevel.get(level) ?? [];
    const reqs = rawReqs.filter((r) => {
      const above: Coord3 = [r[0], r[1], level + 1];
      return !belowCandidates(above[0], above[1], above[2]).some(
        (n) => inDomain(size, n[0], n[1], n[2]) && vol.get(n[0], n[1], n[2]) !== 0,
      );
    });
    if (reqs.length === 0) continue;
    solver.levelsProcessed++;

    const covers = chooseLevelCovers(vol, reqs, level, strategy, solver);

    // chooseLevelCovers 可能因无空列提前退出：核对是否所有需求都被覆盖。
    const coveredAll = reqs.every((r) => covers.some((c) => manhattanXY(c, r) <= 1));
    if (!coveredAll) {
      const firstUnmet = reqs.find((r) => !covers.some((c) => manhattanXY(c, r) <= 1))!;
      unmet = [firstUnmet[0], firstUnmet[1], level + 1];
    }

    for (const c of covers) {
      if (!place(c)) {
        const demandsResolved = countResolvedDemands(hanging, vol, placedKeys, size);
        return failBudgetExhausted(z0, budget, strategy, hanging, placed, solver, demandsTotal, demandsResolved, level, c);
      }
    }

    if (level > z0) {
      // 支撑格在下一层仍需承托（允许水平偏移一格，故把同列作为下一层需求）。
      const next = reqByLevel.get(level - 1) ?? [];
      for (const c of covers) next.push([c[0], c[1], level - 1]);
      reqByLevel.set(level - 1, next);
    }
  }

  const demandsResolved = countResolvedDemands(hanging, vol, placedKeys, size);

  if (unmet) {
    return {
      ...base,
      ok: false,
      status: 'failed',
      supportCells: placed,
      hangingCells: hanging,
      contactCells: [],
      trappedCells: [],
      violations: [
        {
          cell: unmet,
          code: 'out-of-domain',
          message: `支撑链在 (${unmet[0]}, ${unmet[1]}, ${unmet[2]}) 下方找不到工作域内的空列落柱`,
        },
      ],
      reasonCode: 'no-domain-room',
      reason: `至少一条支撑链被工作域边界阻挡，无法落至平台；未满足格 (${unmet[0]}, ${unmet[1]}, ${unmet[2]})`,
      coverage: {
        levelsProcessed: solver.levelsProcessed,
        candidatePositionsEvaluated: solver.candidatePositionsEvaluated,
        demandsResolved,
        demandsTotal,
        iterations: solver.iterations,
        partialSupport: [...placed],
      },
    };
  }

  // 独立复验：搜索器自己的结论不算数，必须通过完整规则校验。
  const validation = validatePlan(vol, placed, z0);
  if (!validation.ok) {
    const nonRemovable = validation.trappedCells.length > 0;
    return {
      ...base,
      ok: false,
      status: 'failed',
      supportCells: placed,
      hangingCells: hanging,
      contactCells: validation.contactCells,
      trappedCells: validation.trappedCells,
      violations: validation.violations,
      reasonCode: nonRemovable ? 'non-removable' : 'budget-exhausted',
      reason: nonRemovable
        ? `生成的支撑中有 ${validation.trappedCells.length} 个不可拆格（封在模型内部），按规则 R6 排除该方案`
        : `完整规则复验发现 ${validation.violations.length} 个未满足格`,
      coverage: {
        levelsProcessed: solver.levelsProcessed,
        candidatePositionsEvaluated: solver.candidatePositionsEvaluated,
        demandsResolved,
        demandsTotal,
        iterations: solver.iterations,
        partialSupport: [...placed],
      },
    };
  }

  return {
    ...base,
    ok: true,
    status: 'valid',
    supportCells: placed,
    hangingCells: hanging,
    trappedCells: [],
    violations: [],
    contactCells: validation.contactCells,
    reasonCode: 'ok',
    reason: `已在预算 ${budget} 内用 ${placed.length} 个支撑格承托全部 ${demandsTotal} 个悬空模型格（${strategy === 'direct' ? '各自直柱' : '允许低层共用'}）`,
    coverage: {
      levelsProcessed: solver.levelsProcessed,
      candidatePositionsEvaluated: solver.candidatePositionsEvaluated,
      demandsResolved: demandsTotal,
      demandsTotal,
      iterations: solver.iterations,
      partialSupport: [],
    },
  };
}

function emptyCoverage(demandsResolved: number, demandsTotal: number): SearchCoverage {
  return {
    levelsProcessed: 0,
    candidatePositionsEvaluated: 0,
    demandsResolved,
    demandsTotal,
    iterations: 0,
    partialSupport: [],
  };
}

/** 一个悬空需求已闭合：其正下层 9 候选内存在模型格或已放置支撑格。 */
function countResolvedDemands(
  hanging: Coord3[],
  vol: OctreeVolume,
  placedKeys: Set<number>,
  size: number,
): number {
  let n = 0;
  for (const h of hanging) {
    const borne = belowCandidates(h[0], h[1], h[2]).some(
      (c) =>
        inDomain(size, c[0], c[1], c[2]) &&
        (vol.get(c[0], c[1], c[2]) !== 0 || placedKeys.has(keyOfTuple(size, c))),
    );
    if (borne) n++;
  }
  return n;
}

function failBudgetExhausted(
  z0: number,
  budget: number,
  strategy: SupportStrategy,
  hanging: Coord3[],
  placed: Coord3[],
  solver: LevelSolver,
  demandsTotal: number,
  demandsResolved: number,
  level: number,
  failedAt: Coord3,
): SupportReport {
  return {
    ok: false,
    status: 'failed',
    strategy,
    platformZ0: z0,
    budget,
    supportCells: [...placed],
    hangingCells: hanging,
    contactCells: [],
    trappedCells: [],
    violations: [
      {
        cell: [failedAt[0], failedAt[1], failedAt[2]],
        code: 'unsupported',
        message: `预算 ${budget} 格在 z=${level} 层用尽，支撑格 (${failedAt[0]}, ${failedAt[1]}, ${failedAt[2]}) 无法放置，其上方需求链未到达平台`,
      },
    ],
    reasonCode: 'budget-exhausted',
    reason: `预算 ${budget} 个支撑格已用尽（最后处理层 z=${level}）；这只表示本次搜索在预算内未找到完整方案，不证明不存在其他方案`,
    coverage: {
      levelsProcessed: solver.levelsProcessed,
      candidatePositionsEvaluated: solver.candidatePositionsEvaluated,
      demandsResolved,
      demandsTotal,
      iterations: solver.iterations,
      partialSupport: [...placed],
    },
  };
}

/**
 * 带策略回退的搜索：优先选定策略；若失败，再尝试另一种策略。
 * 返回第一个通过完整规则的方案，否则返回优先策略的失败报告（含覆盖证据）。
 */
export function planSupportWithFallback(
  vol: OctreeVolume,
  z0: number,
  budget: number,
  preferred: SupportStrategy = 'shared',
): SupportReport {
  const first = planSupport(vol, z0, budget, { strategy: preferred });
  if (first.ok) return first;
  const other: SupportStrategy = preferred === 'shared' ? 'direct' : 'shared';
  const second = planSupport(vol, z0, budget, { strategy: other });
  if (second.ok) return second;
  return first; // 保留优先策略的失败原因与覆盖
}

// ---------------------------------------------------------------------------
// 承托路径：点击某个悬空（或任意）模型格，逐层追踪它落到平台的支撑链
// ---------------------------------------------------------------------------

/**
 * 返回从目标格向下直到平台层的承托路径（含目标格本身与平台落点）。
 * 每一步在 z-1 层的 9 候选内选第一个非空格（模型或支撑）；找不到则中断，
 * 返回已追踪部分并标记 broken。
 */
export function supportPathFor(
  size: number,
  modelKeys: Set<number>,
  supportKeys: Set<number>,
  target: Coord3,
  z0: number,
): { path: Coord3[]; broken: boolean; missingAt: Coord3 | null } {
  const path: Coord3[] = [[target[0], target[1], target[2]]];
  let cur: Coord3 = [target[0], target[1], target[2]];
  while (cur[2] > z0) {
    const next = belowCandidates(cur[0], cur[1], cur[2]).find(
      (n) => inDomain(size, n[0], n[1], n[2]) && (modelKeys.has(keyOfTuple(size, n)) || supportKeys.has(keyOfTuple(size, n))),
    );
    if (!next) return { path, broken: true, missingAt: [cur[0], cur[1], cur[2]] };
    path.push([next[0], next[1], next[2]]);
    cur = next;
  }
  return { path, broken: false, missingAt: null };
}

// ---------------------------------------------------------------------------
// 逐层清单导出 + 独立重读复验
// ---------------------------------------------------------------------------

export function buildLayerManifest(vol: OctreeVolume, report: SupportReport, generatedAt: string): SupportManifest {
  const byLayer = new Map<number, SupportLayer>();
  const ensure = (z: number): SupportLayer => {
    let l = byLayer.get(z);
    if (!l) {
      l = { z, model: [], support: [] };
      byLayer.set(z, l);
    }
    return l;
  };
  for (const c of collectModelCells(vol)) ensure(c[2]).model.push([c[0], c[1], c[2]]);
  for (const c of report.supportCells) ensure(c[2]).support.push([c[0], c[1], c[2]]);
  const layers = [...byLayer.values()].sort((a, b) => a.z - b.z);
  const sortCells = (arr: Coord3[]): void => {
    arr.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]);
  };
  for (const l of layers) {
    sortCells(l.model);
    sortCells(l.support);
  }
  return {
    ruleTag: SUPPORT_RULE_TAG,
    notice: SUPPORT_RULE_NOTICE,
    domainSize: vol.size,
    platformZ0: report.platformZ0,
    budget: report.budget,
    strategy: report.strategy,
    sourceChecksum: vol.checksum(),
    generatedAt,
    layers,
    modelCellCount: layers.reduce((n, l) => n + l.model.length, 0),
    supportCellCount: layers.reduce((n, l) => n + l.support.length, 0),
  };
}

/**
 * 独立重读复验：从导出的逐层清单重建模型/支撑集合，按 R1/R3/R4/R6 重新检查，
 * 不依赖生成时的任何内存状态。同时核对源模型一个格都没有被删除或替换。
 */
export function revalidateManifest(vol: OctreeVolume, manifest: SupportManifest): PlanValidation {
  const supportCells: Coord3[] = [];
  const manifestModel: Coord3[] = [];
  for (const layer of manifest.layers) {
    for (const c of layer.support) supportCells.push([c[0], c[1], c[2]]);
    for (const c of layer.model) manifestModel.push([c[0], c[1], c[2]]);
  }

  const validation = validatePlan(vol, supportCells, manifest.platformZ0);

  // 源模型完整性：清单模型集合必须与当前体积完全一致（不得删源格）。
  const size = vol.size;
  const liveModelKeys = keySet(size, collectModelCells(vol));
  const manifestKeys = keySet(size, manifestModel);
  for (const k of liveModelKeys) {
    if (!manifestKeys.has(k)) {
      const c = coordOfKey(size, k);
      validation.violations.push({
        cell: c,
        code: 'occupied-source',
        message: `导出清单缺失源模型格 (${c[0]}, ${c[1]}, ${c[2]})，源模型任何格不得删除`,
      });
    }
  }
  for (const k of manifestKeys) {
    if (!liveModelKeys.has(k)) {
      const c = coordOfKey(size, k);
      validation.violations.push({
        cell: c,
        code: 'occupied-source',
        message: `导出清单包含当前体积中不存在的模型格 (${c[0]}, ${c[1]}, ${c[2]})`,
      });
    }
  }
  validation.ok = validation.violations.length === 0;
  return validation;
}

/** 单层统计（分层预览用）。 */
export function layerStats(manifest: SupportManifest): Array<{ z: number; model: number; support: number }> {
  return manifest.layers.map((l) => ({ z: l.z, model: l.model.length, support: l.support.length }));
}

// ---------------------------------------------------------------------------
// SupportSession：可持久化的方案状态机（React 无关）
// ---------------------------------------------------------------------------

export class SupportSession {
  status: SupportPlanStatus = 'idle';
  platformZ0 = 0;
  budget = 64;
  strategy: SupportStrategy = 'shared';
  supportCells: Coord3[] = [];
  hangingCells: Coord3[] = [];
  contactCells: Coord3[] = [];
  trappedCells: Coord3[] = [];
  violations: SupportViolation[] = [];
  reasonCode: SupportReasonCode = 'ok';
  reason = '';
  coverage: SearchCoverage = {
    levelsProcessed: 0,
    candidatePositionsEvaluated: 0,
    demandsResolved: 0,
    demandsTotal: 0,
    iterations: 0,
    partialSupport: [],
  };
  sourceChecksum = 0;
  createdAt = '';
  updatedAt = '';

  /** 标记生成中（异步分片期间阻止重复触发）。 */
  begin(z0: number, budget: number, strategy: SupportStrategy): void {
    this.platformZ0 = z0;
    this.budget = budget;
    this.strategy = strategy;
    this.status = 'generating';
    this.violations = [];
    this.reason = '';
    this.touch();
  }

  /** 接收一次搜索报告（合格或失败都完整记录原因与覆盖）。 */
  accept(report: SupportReport, vol: OctreeVolume): void {
    this.status = report.status;
    this.platformZ0 = report.platformZ0;
    this.budget = report.budget;
    this.strategy = report.strategy;
    this.supportCells = report.supportCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.hangingCells = report.hangingCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.contactCells = report.contactCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.trappedCells = report.trappedCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.violations = report.violations;
    this.reasonCode = report.reasonCode;
    this.reason = report.reason;
    this.coverage = report.coverage;
    this.sourceChecksum = vol.checksum();
    if (!this.createdAt) this.createdAt = new Date().toISOString();
    this.touch();
  }

  /** 源改 / 平台改 / 预算收紧：旧方案转待重算（不删除参数，便于作者对照）。 */
  markStale(why: string): void {
    if (this.status === 'idle') return;
    this.status = 'stale';
    this.reason = why;
    this.touch();
  }

  /** 确认方案：只锁定临时支撑，绝不修改源体积。 */
  confirm(): void {
    if (this.status === 'valid') this.status = 'confirmed';
    this.touch();
  }

  /** 撤销确认：只撤走临时支撑；源模型保持不动。 */
  revokeConfirmation(): void {
    this.supportCells = [];
    this.contactCells = [];
    this.trappedCells = [];
    this.violations = [];
    this.reasonCode = 'ok';
    this.reason = '已撤销确认并撤走全部临时支撑；源模型未做任何修改';
    this.coverage = { ...this.coverage, partialSupport: [] };
    this.status = 'idle';
    this.touch();
  }

  /**
   * 判定当前参数/体积下旧方案是否过期。
   * 预算收紧到小于已用支撑格数才算过期；放宽不失效。
   */
  isStaleFor(vol: OctreeVolume, z0: number, budget: number): boolean {
    if (vol.checksum() !== this.sourceChecksum) return true;
    if (z0 !== this.platformZ0) return true;
    if (budget < this.supportCells.length) return true;
    return false;
  }

  /**
   * 用当前体积重新复验已有方案（重开后、生成中挖墙后调用）：
   * 不重新搜索，只按规则定位具体未满足格，并据此更新状态。
   */
  revalidate(vol: OctreeVolume): PlanValidation {
    const result = validatePlan(vol, this.supportCells, this.platformZ0);
    this.hangingCells = result.hangingCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.contactCells = result.contactCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.trappedCells = result.trappedCells.map((c) => [c[0], c[1], c[2]] as Coord3);
    this.violations = result.violations;
    if (!result.ok && (this.status === 'valid' || this.status === 'confirmed' || this.status === 'stale')) {
      this.status = 'stale';
      this.reason = `当前体积下复验发现 ${result.violations.length} 个未满足格，方案待重算`;
    }
    this.touch();
    return result;
  }

  serialize(): SerializedSupportPlan | null {
    if (this.status === 'idle' && this.supportCells.length === 0) return null;
    return {
      ruleTag: SUPPORT_RULE_TAG,
      platformZ0: this.platformZ0,
      budget: this.budget,
      strategy: this.strategy,
      status: this.status,
      supportCells: this.supportCells.map((c) => [c[0], c[1], c[2]]),
      sourceChecksum: this.sourceChecksum,
      hangingCells: this.hangingCells.map((c) => [c[0], c[1], c[2]]),
      contactCells: this.contactCells.map((c) => [c[0], c[1], c[2]]),
      trappedCells: this.trappedCells.map((c) => [c[0], c[1], c[2]]),
      reasonCode: this.reasonCode,
      reason: this.reason,
      coverage: {
        ...this.coverage,
        partialSupport: this.coverage.partialSupport.map((c) => [c[0], c[1], c[2]]),
      },
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  static deserialize(raw: SerializedSupportPlan): SupportSession {
    const s = new SupportSession();
    s.platformZ0 = raw.platformZ0;
    s.budget = raw.budget;
    s.strategy = raw.strategy;
    // 生成中状态无法跨会话保持，落盘后重开按待重算处理。
    s.status = raw.status === 'generating' ? 'stale' : raw.status;
    s.supportCells = raw.supportCells.map((c) => [c[0], c[1], c[2]]);
    s.hangingCells = raw.hangingCells.map((c) => [c[0], c[1], c[2]]);
    s.contactCells = raw.contactCells.map((c) => [c[0], c[1], c[2]]);
    s.trappedCells = raw.trappedCells.map((c) => [c[0], c[1], c[2]]);
    s.reasonCode = raw.reasonCode;
    s.reason = raw.reason;
    s.coverage = {
      ...raw.coverage,
      partialSupport: raw.coverage.partialSupport.map((c) => [c[0], c[1], c[2]]),
    };
    s.sourceChecksum = raw.sourceChecksum;
    s.createdAt = raw.createdAt;
    s.updatedAt = raw.updatedAt;
    return s;
  }

  private touch(): void {
    this.updatedAt = new Date().toISOString();
  }
}
