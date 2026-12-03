import { describe, expect, it } from 'vitest';
import { OctreeVolume } from '../src/core/octree';
import { applySingleCell } from '../src/core/ops';
import { ProjectController } from '../src/core/controller';
import { docFromVolume, parseAndBuild, DEFAULT_MATERIALS } from '../src/core/project';

function makeController(): ProjectController {
  const vol = new OctreeVolume(32);
  const doc = docFromVolume(vol, DEFAULT_MATERIALS, { name: '支撑集成测试' });
  return new ProjectController(doc, vol);
}

describe('ProjectController 支撑状态机集成', () => {
  it('生成→确认→撤销：撤销只删支撑不删源格', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    const token = c.startSupportGeneration(0, 6, 'direct');
    const report = c.finishSupportGeneration(token);
    expect(report?.ok).toBe(true);
    expect(c.support.status).toBe('valid');
    expect(c.support.supportCells).toHaveLength(3);

    expect(c.confirmSupport()).toBe(true);
    expect(c.support.status).toBe('confirmed');

    const checksumBefore = c.vol.checksum();
    c.revokeSupport();
    expect(c.support.status).toBe('idle');
    expect(c.support.supportCells).toHaveLength(0);
    // 源八叉树未被触碰。
    expect(c.vol.checksum()).toBe(checksumBefore);
    expect(c.vol.get(0, 0, 3)).not.toBe(0);
  });

  it('源改使旧方案转 stale，编辑后旧令牌结果被拒绝（生成中挖墙）', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    const token = c.startSupportGeneration(0, 6, 'direct');
    // 生成期间作者改动源模型（模拟挖墙/补格），用真实 diff 提交以驱动失效。
    const diff = applySingleCell(c.vol, [9, 9, 9], 1);
    c.commitEdit('生成中补格', 'cell-add', diff);
    expect(c.support.status).toBe('stale');
    const staleReport = c.finishSupportGeneration(token);
    expect(staleReport).toBeNull(); // 令牌已失效，结果被丢弃
    expect(c.support.status).toBe('stale');
  });

  it('平台改 / 预算收紧触发 stale；放宽预算不失效', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    const token = c.startSupportGeneration(0, 6, 'direct');
    c.finishSupportGeneration(token);
    expect(c.support.status).toBe('valid');

    c.noteSupportParams(2, 6); // 抬高平台
    expect(c.support.status).toBe('stale');

    // 重新生成一个合格方案再测预算。
    const t2 = c.startSupportGeneration(0, 6, 'direct');
    c.finishSupportGeneration(t2);
    expect(c.support.status).toBe('valid');
    c.noteSupportParams(0, 100); // 放宽
    expect(c.support.status).toBe('valid');
    c.noteSupportParams(0, 1); // 收紧到小于已用 3 格
    expect(c.support.status).toBe('stale');
  });

  it('失败方案保留原因与覆盖，且不允许确认', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    applySingleCell(c.vol, [2, 0, 3], 1);
    const token = c.startSupportGeneration(0, 1, 'shared');
    const report = c.finishSupportGeneration(token);
    expect(report?.ok).toBe(false);
    expect(c.support.status).toBe('failed');
    expect(c.support.reasonCode).toBe('budget-exhausted');
    expect(c.support.coverage.demandsTotal).toBe(2);
    expect(c.confirmSupport()).toBe(false); // 失败方案不能确认
  });

  it('toDoc 写入 support、重开经严格校验恢复并复验', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    applySingleCell(c.vol, [2, 0, 3], 1);
    const token = c.startSupportGeneration(0, 6, 'shared');
    c.finishSupportGeneration(token);
    c.confirmSupport();
    const doc = c.toDoc();
    expect(doc.support).toBeDefined();
    expect(doc.support?.status).toBe('confirmed');

    // 独立重读：严格解析 + 支撑段校验。
    const json = JSON.parse(JSON.stringify(doc));
    const { doc: reDoc, volume } = parseAndBuild(json);
    const reopened = new ProjectController(reDoc, volume);
    expect(reopened.support.status).toBe('confirmed');
    expect(reopened.support.supportCells).toHaveLength(3);
    const result = reopened.revalidateSupport();
    expect(result.ok).toBe(true);
  });

  it('loadProject 重置支撑会话；非法 support 段被严格导入拒绝', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    const token = c.startSupportGeneration(0, 6, 'direct');
    c.finishSupportGeneration(token);
    expect(c.support.status).toBe('valid');

    const emptyVol = new OctreeVolume(32);
    const emptyDoc = docFromVolume(emptyVol, DEFAULT_MATERIALS, { name: '空' });
    c.loadProject(emptyDoc, emptyVol);
    expect(c.support.status).toBe('idle');

    // 构造一个 ruleTag 错误的文档，必须整体拒绝。
    const badVol = new OctreeVolume(32);
    const badDoc = docFromVolume(badVol, DEFAULT_MATERIALS, { name: '坏支撑段' });
    badDoc.support = {
      ruleTag: 'real-print-certified',
      platformZ0: 0,
      budget: 4,
      strategy: 'direct',
      status: 'valid',
      supportCells: [],
      sourceChecksum: badVol.checksum(),
      hangingCells: [],
      contactCells: [],
      trappedCells: [],
      reasonCode: 'ok',
      reason: '',
      coverage: {
        levelsProcessed: 0,
        candidatePositionsEvaluated: 0,
        demandsResolved: 0,
        demandsTotal: 0,
        iterations: 0,
        partialSupport: [],
      },
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    expect(() => parseAndBuild(JSON.parse(JSON.stringify(badDoc)))).toThrow(/ruleTag|规则标识/);
  });

  it('撤销/重做源编辑都会使支撑方案失效', () => {
    const c = makeController();
    applySingleCell(c.vol, [0, 0, 3], 1);
    const token = c.startSupportGeneration(0, 6, 'direct');
    c.finishSupportGeneration(token);
    expect(c.support.status).toBe('valid');

    // 真实增格编辑驱动 commitEdit → invalidateSupport。
    const diff = applySingleCell(c.vol, [5, 0, 5], 1);
    c.commitEdit('补格', 'cell-add', diff);
    expect(c.support.status).toBe('stale');

    const t2 = c.startSupportGeneration(0, 16, 'direct');
    c.finishSupportGeneration(t2);
    expect(c.support.status).toBe('valid');
    c.undo();
    expect(c.support.status).toBe('stale');
    c.redo();
    expect(c.support.status).toBe('stale'); // 重做同样改变体积，方案仍需重算
  });
});
