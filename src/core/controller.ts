import { History, cloneSelection } from './history';
import { OctreeVolume } from './octree';
import { docFromVolume, parseAndBuild, DEFAULT_MATERIALS } from './project';
import {
  SupportSession,
  planSupportWithFallback,
  type SupportReport,
  type SupportStrategy,
} from './support';
import type {
  Diff,
  EditKind,
  MaterialDef,
  ProjectDoc,
  Selection,
} from './types';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Framework-agnostic project controller: owns the live octree, material table,
 * selection and undo/redo history. React subscribes via `subscribe`; async view
 * jobs capture `volumeVersion` and must refuse to paint when it changes.
 * Persistence is wired by the UI layer through `onDirty`.
 */
export class ProjectController {
  doc: ProjectDoc;
  vol: OctreeVolume;
  readonly history = new History();
  selection: Selection | null = null;
  activeMaterialId: number;
  saveState: SaveState = 'idle';
  saveMessage = '';
  lastSavedAt: number | null = null;
  /** Increments on every volume-affecting change / project load. */
  volumeVersion = 0;
  /** Increments on every emit (including save-state / material edits). */
  uiTick = 0;

  onDirty: (() => void) | null = null;
  onSaveStateChange: ((s: SaveState, message?: string) => void) | null = null;

  /** 虚构构建规则支撑方案状态机（与体积分离，绝不写入源八叉树）。 */
  support = new SupportSession();
  /**
   * 支撑生成令牌：每次体积变化都递增。异步生成结束时只有令牌未变才接受结果，
   * 否则丢弃结果并把旧方案标记 stale（生成中挖墙的情形）。
   */
  private supportGenToken = 0;

  private listeners = new Set<() => void>();

  constructor(doc: ProjectDoc, vol: OctreeVolume) {
    this.doc = doc;
    this.vol = vol;
    this.activeMaterialId = doc.materials[0]?.id ?? DEFAULT_MATERIALS[0].id;
    if (doc.support) this.support = SupportSession.deserialize(doc.support);
  }

  static createEmpty(size: 32 | 64 | 128, name: string): ProjectController {
    const vol = new OctreeVolume(size);
    const doc = docFromVolume(vol, DEFAULT_MATERIALS, { name });
    return new ProjectController(doc, vol);
  }

  static fromRaw(raw: unknown): ProjectController {
    const { doc, volume } = parseAndBuild(raw);
    return new ProjectController(doc, volume);
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Notify React that something observable changed. */
  emit(): void {
    this.uiTick++;
    for (const fn of this.listeners) fn();
  }

  material(id: number = this.activeMaterialId): MaterialDef | undefined {
    return this.doc.materials.find((m) => m.id === id);
  }

  setActiveMaterial(id: number): void {
    this.activeMaterialId = id;
    if (this.selection) this.selection = { ...this.selection, materialId: id };
    this.emit();
  }

  addMaterial(name: string, rgb: [number, number, number]): MaterialDef {
    const nextId = this.doc.materials.reduce((max, m) => Math.max(max, m.id), 0) + 1;
    const def: MaterialDef = { id: nextId, name: name.trim() || `材料 ${nextId}`, rgb };
    this.doc.materials.push(def);
    this.activeMaterialId = def.id;
    this.emit();
    this.onDirty?.();
    return def;
  }

  setSelection(sel: Selection | null): void {
    this.selection = sel ? cloneSelection(sel) : null;
    this.emit();
  }

  /**
   * Commit one atomic edit. Empty diffs are ignored (e.g. a click that hit no
   * cell). Returns the history entry id, or null when nothing changed.
   */
  commitEdit(
    label: string,
    kind: EditKind,
    diff: Diff,
    selectionAfter: Selection | null = this.selection,
  ): number | null {
    const before = this.selection;
    const entry = this.history.commit(label, kind, diff, before, selectionAfter);
    if (!entry) return null;
    this.selection = selectionAfter ? cloneSelection(selectionAfter) : null;
    this.doc.revision = this.history.version;
    this.volumeVersion++;
    this.invalidateSupport('源模型已修改，旧支撑方案待重算');
    this.emit();
    this.onDirty?.();
    return entry.id;
  }

  undo(): boolean {
    const entry = this.history.undo(this.vol);
    if (!entry) return false;
    this.selection = entry.selectionBefore ? cloneSelection(entry.selectionBefore) : null;
    this.doc.revision = this.history.version;
    this.volumeVersion++;
    this.invalidateSupport('撤销改变了源模型，旧支撑方案待重算');
    this.emit();
    this.onDirty?.();
    return true;
  }

  redo(): boolean {
    const entry = this.history.redo(this.vol);
    if (!entry) return false;
    this.selection = entry.selectionAfter ? cloneSelection(entry.selectionAfter) : null;
    this.doc.revision = this.history.version;
    this.volumeVersion++;
    this.invalidateSupport('重做改变了源模型，旧支撑方案待重算');
    this.emit();
    this.onDirty?.();
    return true;
  }

  /** Replace the whole project (open / import / sample / benchmark). */
  loadProject(doc: ProjectDoc, vol: OctreeVolume): void {
    this.doc = doc;
    this.vol = vol;
    this.history.clear();
    this.selection = null;
    this.activeMaterialId = doc.materials[0]?.id ?? DEFAULT_MATERIALS[0].id;
    this.support = doc.support ? SupportSession.deserialize(doc.support) : new SupportSession();
    this.supportGenToken++;
    this.saveState = 'idle';
    this.saveMessage = '';
    this.lastSavedAt = null;
    this.volumeVersion++;
    this.emit();
  }

  setSaveState(state: SaveState, message = ''): void {
    this.saveState = state;
    this.saveMessage = message;
    if (state === 'saved') this.lastSavedAt = Date.now();
    this.onSaveStateChange?.(state, message);
    this.emit();
  }

  /** Serialise the CURRENT volume/materials (never a stale snapshot). */
  toDoc(): ProjectDoc {
    return docFromVolume(this.vol, this.doc.materials, {
      id: this.doc.id,
      name: this.doc.name,
      revision: this.history.version || this.doc.revision,
      createdAt: this.doc.createdAt,
      support: this.support.serialize(),
    });
  }

  /** Stable token for async view jobs (section render, etc.). */
  currentJobToken(): number {
    return this.volumeVersion;
  }

  // -------------------------------------------------------------------------
  // 虚构构建规则支撑（全部不修改源八叉树）
  // -------------------------------------------------------------------------

  private invalidateSupport(why: string): void {
    this.supportGenToken++;
    this.support.markStale(why);
  }

  /** 平台或预算参数变化：平台改/预算收紧使旧方案转待重算（取消不改源）。 */
  noteSupportParams(z0: number, budget: number): void {
    if (this.support.status === 'idle') return;
    if (this.support.isStaleFor(this.vol, z0, budget)) {
      this.support.markStale(
        z0 !== this.support.platformZ0
          ? `平台高度改为 z0=${z0}，旧支撑方案待重算`
          : `预算收紧到 ${budget}（少于已用 ${this.support.supportCells.length} 格），旧支撑方案待重算`,
      );
      this.supportGenToken++;
      this.emit();
      this.onDirty?.();
    }
  }

  /**
   * 异步生成支撑：先占 generating 状态并返回一个令牌；调用方在后续任务中
   * 调用 finishSupportGeneration。体积在生成期间变化会让令牌失效。
   */
  startSupportGeneration(z0: number, budget: number, strategy: SupportStrategy): number {
    this.support.begin(z0, budget, strategy);
    this.supportGenToken++;
    this.emit();
    return this.supportGenToken;
  }

  /**
   * 执行（或在分片任务结束时提交）一次搜索。令牌不匹配说明生成期间源被改动，
   * 结果必须丢弃并保留 stale 状态，绝不把新支撑画到旧/新模型上冒充有效。
   */
  finishSupportGeneration(token: number): SupportReport | null {
    if (token !== this.supportGenToken) return null;
    const report = planSupportWithFallback(
      this.vol,
      this.support.platformZ0,
      this.support.budget,
      this.support.strategy,
    );
    if (token !== this.supportGenToken) return null;
    this.support.accept(report, this.vol);
    this.emit();
    this.onDirty?.();
    return report;
  }

  /** 取消生成：不改动源模型，仅把 generating 还原为待重算/空闲。 */
  cancelSupportGeneration(token: number): void {
    if (token !== this.supportGenToken) return;
    if (this.support.status === 'generating') {
      this.support.markStale('作者取消了生成，方案待重算');
    }
    this.emit();
  }

  /** 确认合格方案（只锁定临时支撑，不触碰源模型）。 */
  confirmSupport(): boolean {
    if (this.support.status !== 'valid') return false;
    this.support.confirm();
    this.emit();
    this.onDirty?.();
    return true;
  }

  /** 撤销确认：只撤走临时支撑；源模型一格不动。 */
  revokeSupport(): void {
    this.support.revokeConfirmation();
    this.supportGenToken++;
    this.emit();
    this.onDirty?.();
  }

  /**
   * 用当前体积重新复验已有方案（重开后 / 生成中挖墙后）：不重新搜索，
   * 只按规则定位具体未满足格。
   */
  revalidateSupport() {
    const result = this.support.revalidate(this.vol);
    this.emit();
    return result;
  }
}
