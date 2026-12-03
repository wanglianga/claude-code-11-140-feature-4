import { applyBox, applySingleCell } from './ops';
import { OctreeVolume } from './octree';
import { DEFAULT_MATERIALS, docFromVolume, parseAndBuild } from './project';
import { ProjectController } from './controller';
import type { ProjectDoc } from './types';

/**
 * Curated opening scene: a 128 domain with a 72^3 solid stone block, a tunnel
 * bored all the way through along X (a real through-hole), a plank deck and a
 * few repaired cells inside — the "dig a tunnel, look inside, patch a few
 * cells" narrative from the task brief.
 */
export function buildTunnelScene(): { doc: ProjectDoc; volume: OctreeVolume } {
  const size = 128 as const;
  const vol = new OctreeVolume(size, 0);

  // Solid block centred in the domain: [-36, 36)^3 (edge 72).
  applyBox(vol, [-36, -36, -36], [36, 36, 36], 1);

  // Tunnel through the whole block along X: bore Y ∈ [-8,8), Z ∈ [-6,6).
  applyBox(vol, [-36, -8, -6], [36, 8, 6], 0);

  // Plank deck along the tunnel floor: Y ∈ [-8,-6), spanning the bore.
  applyBox(vol, [-16, -8, -6], [16, -6, 6], 4);

  // Two oak support frames inside the tunnel (single-cell-thick X layers).
  applyBox(vol, [-12, -6, -6], [-11, 6, 6], 3);
  applyBox(vol, [11, -6, -6], [12, 6, 6], 3);

  // A few deliberately patched cells (gold markers + stone plug) that the
  // author can later add/delete individually.
  applySingleCell(vol, [0, -6, 0], 9);
  applySingleCell(vol, [0, -6, 1], 9);
  applySingleCell(vol, [2, -6, -1], 2);
  applySingleCell(vol, [-2, -6, 2], 2);
  applySingleCell(vol, [6, 5, 0], 8); // red brick repair on the tunnel ceiling

  const doc = docFromVolume(vol, DEFAULT_MATERIALS, { name: '隧道示范 · 128', revision: 0 });
  return { doc, volume: vol };
}

export function buildTunnelSample(): ProjectDoc {
  return buildTunnelScene().doc;
}

/** Ready-to-use controller for the tunnel sample (re-validates the doc). */
export function createTunnelController(): ProjectController {
  const { doc } = buildTunnelScene();
  const { volume } = parseAndBuild(JSON.parse(JSON.stringify(doc)));
  return new ProjectController(doc, volume);
}

/** Empty 128 project doc used by the benchmark runner. */
export function buildEmpty128(name: string): ProjectDoc {
  const vol = new OctreeVolume(128 as const, 0);
  return docFromVolume(vol, DEFAULT_MATERIALS, { name, revision: 0 });
}

/**
 * 虚构构建规则教学样例（32 域）：平台 z=0，模型仅有两个悬空格
 * (0,0,3) 与 (2,0,3)。预算 6 时直柱需 6 格，shared 可共用 (1,0,* ) 三格。
 */
export function buildSupportHangingScene(): { doc: ProjectDoc; volume: OctreeVolume } {
  const size = 32 as const;
  const vol = new OctreeVolume(size, 0);
  applySingleCell(vol, [0, 0, 3], 1);
  applySingleCell(vol, [2, 0, 3], 1);
  const doc = docFromVolume(vol, DEFAULT_MATERIALS, { name: '支撑教学 · 双悬格 32', revision: 0 });
  return { doc, volume: vol };
}

export function createSupportHangingController(): ProjectController {
  const { doc } = buildSupportHangingScene();
  const { volume } = parseAndBuild(JSON.parse(JSON.stringify(doc)));
  const controller = new ProjectController(doc, volume);
  controller.support.budget = 6; // 题目规定预算
  return controller;
}

/**
 * 封闭空腔教学样例（32 域）：四壁+顶板封死、底面由平台充当的密封房间，
 * 空腔内一个悬空金格；其支撑柱无法到达工作域边界，用于演示 R6 不可拆阻断。
 */
export function buildSealedCavityScene(): { doc: ProjectDoc; volume: OctreeVolume } {
  const size = 32 as const;
  const vol = new OctreeVolume(size, 0);
  // 外壁 x=0/4、y=0/4，顶板 z=3；内部空腔 x,y∈[1,4)，z∈[0,3)。
  applyBox(vol, [0, 0, 0], [5, 5, 4], 1);
  applyBox(vol, [1, 1, 0], [4, 4, 3], 0);
  applySingleCell(vol, [2, 2, 2], 9);
  const doc = docFromVolume(vol, DEFAULT_MATERIALS, { name: '支撑教学 · 封闭空腔 32', revision: 0 });
  return { doc, volume: vol };
}

export function createSealedCavityController(): ProjectController {
  const { doc } = buildSealedCavityScene();
  const { volume } = parseAndBuild(JSON.parse(JSON.stringify(doc)));
  const controller = new ProjectController(doc, volume);
  controller.support.budget = 16;
  return controller;
}
