import { describe, expect, it } from 'vitest';
import { OctreeVolume } from '../src/core/octree';
import { applySingleCell, applyBox } from '../src/core/ops';
import { keyOf, coordOfKey } from '../src/core/coords';
import {
  SUPPORT_RULE_TAG,
  SupportSession,
  belowCandidates,
  buildLayerManifest,
  collectModelCells,
  computeRemovability,
  findCellsBelowPlatform,
  findContactCells,
  findHangingCells,
  keySet,
  planSupport,
  planSupportWithFallback,
  revalidateManifest,
  supportPathFor,
  validatePlan,
} from '../src/core/support';
import type { Coord3 } from '../src/core/types';

function vol32(): OctreeVolume {
  return new OctreeVolume(32);
}

function cellSet(cells: Coord3[]): Set<string> {
  return new Set(cells.map((c) => c.join(',')));
}

describe('虚构构建规则 · 基础检测', () => {
  it('R3 正下层候选恰为十字 5 个、只降一层、水平曼哈顿 <=1（禁止斜跨两轴）', () => {
    const cand = belowCandidates(5, 7, 3);
    expect(cand).toHaveLength(5);
    for (const [x, y, z] of cand) {
      expect(z).toBe(2); // 只降一层，绝不跨两层
      expect(Math.abs(x - 5) + Math.abs(y - 7)).toBeLessThanOrEqual(1);
    }
    // 对角线 (±1,±1) 属于斜跨两轴，必须不在候选内。
    const tags = new Set(cand.map((c) => c.join(',')));
    expect(tags.has('6,8,2')).toBe(false);
    expect(tags.has('4,6,2')).toBe(false);
    expect(tags.has('5,7,2')).toBe(true); // 同位垂直向下
  });

  it('平台层模型格天然承托，不算悬空', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 0], 1);
    applySingleCell(vol, [1, 0, 0], 1);
    expect(findHangingCells(vol, 0)).toEqual([]);
    const report = planSupport(vol, 0, 6);
    expect(report.ok).toBe(true);
    expect(report.supportCells).toHaveLength(0);
  });

  it('R1：低于平台的模型格被定位并拒绝', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, -2], 1);
    const bad = findCellsBelowPlatform(vol, 0);
    expect(bad).toEqual([[0, 0, -2]]);
    const report = planSupport(vol, 0, 10);
    expect(report.ok).toBe(false);
    expect(report.reasonCode).toBe('model-below-platform');
    expect(report.violations[0].cell).toEqual([0, 0, -2]);
  });
});

describe('题目规定场景：平台 z=0，模型仅 (0,0,3) 与 (2,0,3)，预算 6', () => {
  function fixture(): OctreeVolume {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    applySingleCell(vol, [2, 0, 3], 1);
    return vol;
  }

  it('两个悬空格被准确识别', () => {
    const vol = fixture();
    const hanging = findHangingCells(vol, 0);
    expect(cellSet(hanging)).toEqual(cellSet([[0, 0, 3], [2, 0, 3]]));
  });

  it('形态一：各自直柱共 6 格，逐层承托合法', () => {
    const vol = fixture();
    const report = planSupport(vol, 0, 6, { strategy: 'direct' });
    expect(report.ok, report.reason).toBe(true);
    expect(report.supportCells).toHaveLength(6);
    const expected = cellSet([
      [0, 0, 2], [0, 0, 1], [0, 0, 0],
      [2, 0, 2], [2, 0, 1], [2, 0, 0],
    ]);
    expect(cellSet(report.supportCells)).toEqual(expected);
    // 独立规则复验必须通过。
    const validation = validatePlan(vol, report.supportCells, 0);
    expect(validation.ok, JSON.stringify(validation.violations)).toBe(true);
    // 每个支撑都接触模型或另一条最终通向模型的链；这里直接接触模型的是 z=2 两格。
    expect(cellSet(validation.contactCells)).toEqual(cellSet([[0, 0, 2], [2, 0, 2]]));
  });

  it('形态二：shared 共用柱 (1,0,2)/(1,0,1)/(1,0,0) 三格，逐层合法', () => {
    const vol = fixture();
    const report = planSupport(vol, 0, 6, { strategy: 'shared' });
    expect(report.ok, report.reason).toBe(true);
    expect(report.supportCells).toHaveLength(3);
    expect(cellSet(report.supportCells)).toEqual(
      cellSet([[1, 0, 2], [1, 0, 1], [1, 0, 0]]),
    );
    const validation = validatePlan(vol, report.supportCells, 0);
    expect(validation.ok, JSON.stringify(validation.violations)).toBe(true);
    // (1,0,2) 同时与两个悬空模型格满足 |dx|+|dy|=1 的承托关系。
    expect(cellSet(validation.contactCells)).toEqual(cellSet([[1, 0, 2]]));
    // 逐层清单：z=2 层支撑承托 z=3 层两个模型格。
    const manifest = buildLayerManifest(vol, report, '2026-12-03T00:00:00.000Z');
    const z2 = manifest.layers.find((l) => l.z === 2)!;
    expect(z2.support).toEqual([[1, 0, 2]]);
    const z3 = manifest.layers.find((l) => l.z === 3)!;
    expect(cellSet(z3.model)).toEqual(cellSet([[0, 0, 3], [2, 0, 3]]));
  });

  it('两种形态都通过逐层承托与可拆规则（程序交付选定路线）', () => {
    const vol = fixture();
    for (const strategy of ['direct', 'shared'] as const) {
      const r = planSupport(vol, 0, 6, { strategy });
      expect(r.status).toBe('valid');
      const v = validatePlan(vol, r.supportCells, 0);
      expect(v.ok).toBe(true);
      expect(v.trappedCells).toHaveLength(0);
    }
    // 带策略回退的入口默认优先 shared（更省格）。
    const picked = planSupportWithFallback(vol, 0, 6, 'shared');
    expect(picked.supportCells).toHaveLength(3);
  });

  it('预算不足时不得部分合格：预算 2 只能失败并保留覆盖证据', () => {
    const vol = fixture();
    const report = planSupport(vol, 0, 2, { strategy: 'shared' });
    expect(report.ok).toBe(false);
    expect(report.status).toBe('failed');
    expect(report.reasonCode).toBe('budget-exhausted');
    // 不能谎称证明不存在：原因文案明确只是“本次搜索未找到”。
    expect(report.reason).toContain('不证明不存在');
    // 搜索覆盖必须真实记录处理层数、候选评估与需求总数。
    expect(report.coverage.demandsTotal).toBe(2);
    expect(report.coverage.levelsProcessed).toBeGreaterThan(0);
    expect(report.coverage.candidatePositionsEvaluated).toBeGreaterThan(0);
    expect(report.coverage.partialSupport.length).toBeGreaterThan(0);
    // 部分支撑绝不能通过完整规则复验成合格。
    expect(validatePlan(vol, report.supportCells, 0).ok).toBe(false);
  });

  it('点击悬空格可逐层查看承托路径，直到平台落点', () => {
    const vol = fixture();
    const report = planSupport(vol, 0, 6, { strategy: 'direct' });
    const modelKeys = keySet(32, collectModelCells(vol));
    const supportKeys = keySet(32, report.supportCells);
    const path0 = supportPathFor(32, modelKeys, supportKeys, [0, 0, 3], 0);
    expect(path0.broken).toBe(false);
    expect(path0.path).toEqual([[0, 0, 3], [0, 0, 2], [0, 0, 1], [0, 0, 0]]);
    // 缺一层支撑时路径中断并定位缺失位置。
    const brokenKeys = keySet(
      32,
      report.supportCells.filter((c) => !(c[0] === 0 && c[2] === 1)),
    );
    const broken = supportPathFor(32, modelKeys, brokenKeys, [0, 0, 3], 0);
    expect(broken.broken).toBe(true);
    expect(broken.missingAt).toEqual([0, 0, 2]);
  });
});

describe('R6 可拆性：封闭空腔内悬格必须阻断方案', () => {
  it('完全封在模型壳内的支撑格被判定不可拆', () => {
    const vol = vol32();
    // 5×5×5 实心壳（外框 x,y,z ∈ [0,5)），内部 (1..3)^3 为空。
    applyBox(vol, [0, 0, 0], [5, 5, 5], 1);
    applyBox(vol, [1, 1, 1], [4, 4, 4], 0);
    // 在封闭空腔顶部放一个悬空模型格 (2,2,3)。
    applySingleCell(vol, [2, 2, 3], 9);
    const hanging = findHangingCells(vol, 0);
    expect(cellSet(hanging)).toContain('2,2,3');

    const report = planSupport(vol, 0, 64, { strategy: 'direct' });
    // 直柱 (2,2,2),(2,2,1),(2,2,0) 全部封在壳内（z=0 也是壳的底板），不可拆。
    expect(report.ok).toBe(false);
    expect(report.reasonCode).toBe('non-removable');
    expect(report.trappedCells.length).toBeGreaterThan(0);
    for (const c of report.trappedCells) {
      expect(c[0]).toBe(2);
      expect(c[1]).toBe(2);
    }

    // 直接验证洪水填充：这些支撑格到不了任何工作域边界。
    const modelKeys = keySet(32, collectModelCells(vol));
    const supportKeys = keySet(32, report.supportCells);
    const rem = computeRemovability(32, modelKeys, supportKeys, 0);
    expect(rem.trapped.length).toBe(supportKeys.size);
    expect(rem.reachable.length).toBe(0);
  });

  it('开一个通道到工作域边界后，同样的柱变为可拆、方案合格', () => {
    const vol = vol32();
    applyBox(vol, [0, 0, 0], [5, 5, 5], 1);
    applyBox(vol, [1, 1, 1], [4, 4, 4], 0);
    applySingleCell(vol, [2, 2, 3], 9);
    // 沿 -X 方向从空腔挖到工作域边界（x 最小为 -16），形成逃生通道。
    for (let x = 1; x >= -16; x--) applySingleCell(vol, [x, 2, 2], 0);
    const report = planSupport(vol, 0, 64, { strategy: 'direct' });
    expect(report.ok, report.reason).toBe(true);
    const validation = validatePlan(vol, report.supportCells, 0);
    expect(validation.trappedCells).toHaveLength(0);
  });

  it('平台底面不是出口：落到平台层 z=0 的封闭房间内支撑仍不可拆', () => {
    const vol = vol32();
    // 密封房间：四壁 x=0/4、y=0/4，顶板 z=3；底面不建墙，由平台充当。
    // 内部空腔 x,y∈[1,4)，z∈[0,3)，直接坐到平台上。
    applyBox(vol, [0, 0, 0], [5, 5, 4], 1);
    applyBox(vol, [1, 1, 0], [4, 4, 3], 0);
    applySingleCell(vol, [2, 2, 2], 9); // 空腔内悬空金格
    expect(cellSet(findHangingCells(vol, 0))).toEqual(cellSet([[2, 2, 2]]));
    const report = planSupport(vol, 0, 16, { strategy: 'direct' });
    expect(report.ok).toBe(false);
    expect(report.reasonCode).toBe('non-removable');
    // 直柱 (2,2,1) 与落在平台层的 (2,2,0) 都被四壁+顶板+平台封住，不可拆。
    expect(report.trappedCells.map((c) => c.join(',')).sort()).toEqual(['2,2,0', '2,2,1']);
    const modelKeys = keySet(32, collectModelCells(vol));
    const rem = computeRemovability(32, modelKeys, keySet(32, report.supportCells), 0);
    expect(rem.reachable).toHaveLength(0);
  });
});

describe('R4/R5：放置合法性与预算', () => {
  it('支撑只能放原空格：占用源模型格的伪方案被独立校验拒绝', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    applySingleCell(vol, [0, 0, 2], 1); // 作者手工把柱位建成模型
    applySingleCell(vol, [0, 0, 1], 1);
    applySingleCell(vol, [0, 0, 0], 1);
    // 此时模型自身已经逐层承托，无需支撑。
    expect(planSupport(vol, 0, 6).ok).toBe(true);
    // 伪造一个占用源格的“支撑”清单，validatePlan 必须拒绝且不删除源格。
    const fake = validatePlan(vol, [[0, 0, 2]], 0);
    expect(fake.ok).toBe(false);
    expect(fake.violations.some((v) => v.code === 'occupied-source')).toBe(true);
    expect(vol.get(0, 0, 2)).not.toBe(0);
  });

  it('支撑不得低于平台或越出工作域', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 2], 1);
    const v1 = validatePlan(vol, [[0, 0, -1]], 0);
    expect(v1.violations.some((x) => x.code === 'below-platform')).toBe(true);
    const v2 = validatePlan(vol, [[16, 0, 0]], 0); // 域上界是 16（半开）
    expect(v2.violations.some((x) => x.code === 'out-of-domain')).toBe(true);
  });

  it('放宽预算不使旧方案失效，收紧到小于已用格数才失效', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    const session = new SupportSession();
    const report = planSupport(vol, 0, 6, { strategy: 'direct' });
    session.accept(report, vol);
    expect(session.isStaleFor(vol, 0, 100)).toBe(false); // 放宽
    expect(session.isStaleFor(vol, 0, 2)).toBe(true); // 收紧
    expect(session.isStaleFor(vol, 1, 6)).toBe(true); // 平台改
    applySingleCell(vol, [5, 5, 5], 1);
    expect(session.isStaleFor(vol, 0, 6)).toBe(true); // 源改
  });
});

describe('导出逐层清单与独立重读复验', () => {
  it('模型与支撑分层分开列出，重读后按承托+可拆规则重新检查通过', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    applySingleCell(vol, [2, 0, 3], 1);
    const report = planSupport(vol, 0, 6, { strategy: 'shared' });
    const manifest = buildLayerManifest(vol, report, '2026-12-03T00:00:00.000Z');
    expect(manifest.ruleTag).toBe(SUPPORT_RULE_TAG);
    expect(manifest.notice).toContain('虚构');
    expect(manifest.modelCellCount).toBe(2);
    expect(manifest.supportCellCount).toBe(3);
    // 每层模型与支撑是两个独立数组。
    for (const layer of manifest.layers) {
      const overlap = layer.model.filter((m) => layer.support.some((s) => s.join(',') === m.join(',')));
      expect(overlap).toHaveLength(0);
    }
    const recheck = revalidateManifest(vol, manifest);
    expect(recheck.ok, JSON.stringify(recheck.violations)).toBe(true);

    // 模拟“缺一层支撑”：删掉 z=1 层后重读必须定位未满足格。
    const broken = {
      ...manifest,
      layers: manifest.layers
        .map((l) =>
          l.z === 1 ? { ...l, support: l.support.filter((c) => c[2] !== 1) } : l,
        )
        .filter((l) => l.z !== 1 || l.model.length > 0),
    };
    const recheckBroken = revalidateManifest(vol, broken);
    expect(recheckBroken.ok).toBe(false);
    expect(recheckBroken.violations.some((v) => v.code === 'unsupported')).toBe(true);
  });

  it('清单缺失源模型格时被判 occupied-source（源格不得删除）', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    applySingleCell(vol, [2, 0, 3], 1);
    const report = planSupport(vol, 0, 6);
    const manifest = buildLayerManifest(vol, report, '2026-12-03T00:00:00.000Z');
    // 从清单中抹掉一个源模型格。
    manifest.layers.find((l) => l.z === 3)!.model.shift();
    const recheck = revalidateManifest(vol, manifest);
    expect(recheck.ok).toBe(false);
    expect(recheck.violations.some((v) => v.code === 'occupied-source')).toBe(true);
  });

  it('SupportSession 序列化/反序列化保留状态，生成中状态重开按待重算处理', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    const session = new SupportSession();
    session.accept(planSupport(vol, 0, 6, { strategy: 'direct' }), vol);
    session.confirm();
    const raw = session.serialize()!;
    expect(raw.status).toBe('confirmed');
    const restored = SupportSession.deserialize(raw);
    expect(restored.status).toBe('confirmed');
    expect(restored.supportCells).toHaveLength(3);
    // 重开后用当前体积复验仍合法。
    expect(restored.revalidate(vol).ok).toBe(true);

    const generating = SupportSession.deserialize({ ...raw, status: 'generating' });
    expect(generating.status).toBe('stale');
  });

  it('撤销确认只撤走临时支撑，源模型一格不动', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    const before = vol.checksum();
    const session = new SupportSession();
    session.accept(planSupport(vol, 0, 6), vol);
    session.confirm();
    session.revokeConfirmation();
    expect(session.status).toBe('idle');
    expect(session.supportCells).toHaveLength(0);
    expect(vol.checksum()).toBe(before);
    expect(vol.get(0, 0, 3)).not.toBe(0);
  });
});

describe('生成中挖墙 / 缺支撑定位', () => {
  it('缺一层支撑后复验转 stale 并定位具体未满足格（支撑独立于源八叉树）', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    const session = new SupportSession();
    session.accept(planSupport(vol, 0, 6, { strategy: 'direct' }), vol);
    session.confirm();
    const beforeChecksum = vol.checksum();
    // 模拟支撑链中段缺失：支撑不写入八叉树，直接从会话抽走 (0,0,1)。
    session.supportCells = session.supportCells.filter((c) => !(c[0] === 0 && c[1] === 0 && c[2] === 1));
    const result = session.revalidate(vol);
    expect(result.ok).toBe(false);
    expect(session.status).toBe('stale');
    const unsupported = result.violations
      .filter((v) => v.code === 'unsupported')
      .map((v) => v.cell.join(','));
    // (0,0,2) 失去正下层承托（(0,0,1) 缺失且 9 候选无其他格）。
    expect(unsupported).toContain('0,0,2');
    // 源八叉树自始至终未被支撑逻辑触碰。
    expect(vol.checksum()).toBe(beforeChecksum);
  });

  it('源模型被挖改后，旧方案复验转 stale（生成中挖墙）', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    const session = new SupportSession();
    session.accept(planSupport(vol, 0, 6, { strategy: 'direct' }), vol);
    expect(session.isStaleFor(vol, 0, 6)).toBe(false);
    // 作者在生成/确认后改动源模型（新增一个悬空格，旧方案不再覆盖它）。
    applySingleCell(vol, [8, 0, 5], 1);
    expect(session.isStaleFor(vol, 0, 6)).toBe(true);
    const result = session.revalidate(vol);
    expect(result.ok).toBe(false);
    expect(result.hangingCells.map((c) => c.join(','))).toContain('8,0,5');
    expect(session.status).toBe('stale');
  });

  it('接触模型格统计：所有与模型六邻相邻的支撑格都被列出', () => {
    const vol = vol32();
    applySingleCell(vol, [0, 0, 3], 1);
    const report = planSupport(vol, 0, 6, { strategy: 'direct' });
    const modelKeys = keySet(32, collectModelCells(vol));
    const contacts = findContactCells(32, modelKeys, report.supportCells);
    expect(contacts.map((c) => c.join(','))).toContain('0,0,2');
    expect(contacts.map((c) => c.join(','))).not.toContain('0,0,0');
  });
});

describe('更大模型的预算与共用策略', () => {
  it('一排悬格：shared 用量不超过 direct，且两者都通过完整规则', () => {
    const vol = vol32();
    // z=4 一排 6 个悬格。
    for (let x = 0; x < 6; x++) applySingleCell(vol, [x, 0, 4], 1);
    const direct = planSupport(vol, 0, 100, { strategy: 'direct' });
    const shared = planSupport(vol, 0, 100, { strategy: 'shared' });
    expect(direct.ok).toBe(true);
    expect(shared.ok).toBe(true);
    expect(shared.supportCells.length).toBeLessThanOrEqual(direct.supportCells.length);
    expect(validatePlan(vol, shared.supportCells, 0).ok).toBe(true);
    // 预算卡到 shared 也不够时必须失败，不得交付部分方案。
    const tight = planSupport(vol, 0, 3, { strategy: 'shared' });
    expect(tight.ok).toBe(false);
    expect(tight.coverage.demandsTotal).toBe(6);
  });

  it('canonical key 往返：支撑格坐标经 keyOf/coordOfKey 不丢失', () => {
    const c: Coord3 = [-13, 7, 11];
    const k = keyOf(32, c[0], c[1], c[2]);
    expect(coordOfKey(32, k)).toEqual(c);
  });
});
