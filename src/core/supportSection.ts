import { keyOf } from './coords';
import type { OctreeVolume } from './octree';
import type { Coord3 } from './types';

/**
 * 虚构支撑的逐层预览栅格（纯数据，观察用，绝不修改体积）。
 * 固定俯视 XY 平面（z = layer）：canvas u(左→右) = x 递增，
 * canvas v(上→下) = y 递减（+Y 在顶部，与 section.ts 的 z 轴切片一致）。
 * 模型与支撑用不同颜色明确区分，避免“被模型遮住就画成支撑”的混淆。
 */

export type SupportCellKind =
  | 'empty'
  | 'model'
  | 'support'
  | 'contact'
  | 'trapped'
  | 'hanging'
  | 'path';

export interface SupportLayerImage {
  size: number;
  layer: number;
  rgba: Uint8ClampedArray;
  /** 每像素的分类，顺序与 rgba 相同。 */
  kinds: Uint8Array;
  buildMs: number;
  coordAtPixel(u: number, v: number): Coord3;
}

// 与 styles.css 暗色调协调的分类配色。
const COLORS: Record<Exclude<SupportCellKind, 'empty'>, [number, number, number]> = {
  model: [128, 134, 148], // 石砖灰：源模型
  hanging: [232, 196, 72], // 琥珀：悬空模型格
  support: [58, 150, 220], // 青蓝：普通支撑
  contact: [240, 180, 60], // 亮金：接触模型的支撑
  trapped: [220, 60, 60], // 红：不可拆支撑
  path: [64, 220, 120], // 绿：承托路径
};
const BG: [number, number, number] = [13, 18, 28];

const KIND_CODE: Record<Exclude<SupportCellKind, 'empty'>, number> = {
  model: 1,
  support: 2,
  contact: 3,
  trapped: 4,
  hanging: 5,
  path: 6,
};

export interface SupportLayerInputs {
  supportCells: Coord3[];
  contactCells: Coord3[];
  trappedCells: Coord3[];
  hangingCells: Coord3[];
  pathCells: Coord3[];
}

export function buildSupportLayerImage(
  vol: OctreeVolume,
  layer: number,
  platformZ0: number,
  inputs: SupportLayerInputs,
): SupportLayerImage {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const S = vol.size;
  const O = S / 2;
  const rgba = new Uint8ClampedArray(S * S * 4);
  const kinds = new Uint8Array(S * S);

  const tag = (cells: Coord3[]): Set<number> => {
    const s = new Set<number>();
    for (const c of cells) if (c[2] === layer) s.add(keyOf(S, c[0], c[1], c[2]));
    return s;
  };
  const supportSet = tag(inputs.supportCells);
  const contactSet = tag(inputs.contactCells);
  const trappedSet = tag(inputs.trappedCells);
  const hangingSet = tag(inputs.hangingCells);
  const pathSet = tag(inputs.pathCells);

  const paint = (u: number, v: number, kind: Exclude<SupportCellKind, 'empty'>): void => {
    const p = (v * S + u) * 4;
    const rgb = COLORS[kind];
    rgba[p] = rgb[0];
    rgba[p + 1] = rgb[1];
    rgba[p + 2] = rgb[2];
    rgba[p + 3] = 255;
    kinds[v * S + u] = KIND_CODE[kind];
  };

  for (let v = 0; v < S; v++) {
    for (let u = 0; u < S; u++) {
      const x = u - O;
      const y = O - 1 - v; // 顶行是最大 y
      const p = (v * S + u) * 4;
      const k = keyOf(S, x, y, layer);
      const isModel = vol.get(x, y, layer) !== 0;

      // 优先级：不可拆 > 路径 > 接触 > 普通支撑 > 悬空模型 > 普通模型 > 空。
      if (trappedSet.has(k)) paint(u, v, 'trapped');
      else if (pathSet.has(k) && !isModel) paint(u, v, 'path');
      else if (contactSet.has(k)) paint(u, v, 'contact');
      else if (supportSet.has(k)) paint(u, v, 'support');
      else if (hangingSet.has(k) || (isModel && isHanging(vol, x, y, layer, platformZ0))) paint(u, v, 'hanging');
      else if (isModel) paint(u, v, 'model');
      else {
        rgba[p] = BG[0];
        rgba[p + 1] = BG[1];
        rgba[p + 2] = BG[2];
        rgba[p + 3] = 255;
      }
    }
  }

  return {
    size: S,
    layer,
    rgba,
    kinds,
    buildMs: typeof performance !== 'undefined' ? performance.now() - t0 : Date.now() - t0,
    coordAtPixel: (u, v) => [u - O, O - 1 - v, layer],
  };
}

/** 该模型格在给定平台下是否悬空（正下层十字 5 候选无模型）。 */
function isHanging(vol: OctreeVolume, x: number, y: number, z: number, platformZ0: number): boolean {
  if (z <= platformZ0) return false;
  const cross: Array<[number, number]> = [
    [0, 0],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  return !cross.some(([dx, dy]) => vol.get(x + dx, y + dy, z - 1) !== 0);
}

export const SUPPORT_LAYER_LEGEND: Array<{ kind: Exclude<SupportCellKind, 'empty'>; label: string }> = [
  { kind: 'model', label: '源模型' },
  { kind: 'hanging', label: '悬空模型格' },
  { kind: 'support', label: '普通支撑' },
  { kind: 'contact', label: '接触模型的支撑' },
  { kind: 'trapped', label: '不可拆支撑' },
  { kind: 'path', label: '承托路径' },
];

export function supportKindColor(kind: Exclude<SupportCellKind, 'empty'>): string {
  const [r, g, b] = COLORS[kind];
  return `rgb(${r},${g},${b})`;
}
