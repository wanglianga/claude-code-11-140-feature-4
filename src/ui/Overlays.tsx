import { useState } from 'react';
import type { ProjectMeta } from '../storage/idb';
import type { BenchReport } from '../core/benchmark';
import { formatBenchReport } from '../core/benchmark';

export interface ToastItem {
  id: number;
  message: string;
  kind: 'info' | 'error' | 'success';
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toast-stack">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => onDismiss(t.id)}>
          <span className="toast-dot" />
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
}

function ModalShell({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="modal-close" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function ProjectsModal({
  open,
  projects,
  loading,
  onClose,
  onOpen,
  onDelete,
  onRefresh,
}: {
  open: boolean;
  projects: ProjectMeta[];
  loading: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onRefresh: () => void;
}) {
  if (!open) return null;
  return (
    <ModalShell title="IndexedDB 工程库" onClose={onClose}>
      <div className="modal-toolbar">
        <span className="muted">工程保存在浏览器 IndexedDB（数据库 voxel-tunnel-studio-db）</span>
        <button className="mini-btn" onClick={onRefresh} disabled={loading}>
          刷新列表
        </button>
      </div>
      {loading ? (
        <div className="empty-hint">正在读取…</div>
      ) : projects.length === 0 ? (
        <div className="empty-hint">还没有保存的工程。编辑会自动保存，也可以用顶栏「保存」或「导出 JSON」。</div>
      ) : (
        <div className="project-list">
          {projects.map((p) => (
            <div key={p.id} className="project-item">
              <div className="project-info">
                <div className="project-name">{p.name}</div>
                <div className="project-meta">
                  S={p.size} · revision v{p.revision} · 更新于 {new Date(p.updatedAt).toLocaleString('zh-CN')}
                </div>
              </div>
              <div className="project-actions">
                <button className="mini-btn primary" onClick={() => onOpen(p.id)}>
                  打开
                </button>
                <button
                  className="mini-btn danger"
                  onClick={() => {
                    if (confirm(`删除工程「${p.name}」？此操作只删除浏览器本地记录。`)) onDelete(p.id);
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </ModalShell>
  );
}

export function BenchModal({
  open,
  running,
  progress,
  report,
  onClose,
}: {
  open: boolean;
  running: boolean;
  progress: string;
  report: BenchReport | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  if (!open) return null;
  const text = report ? formatBenchReport(report) : '';
  return (
    <ModalShell title="128 边长 · 结构准备与更新代价基准" onClose={onClose} wide>
      {running && (
        <div className="bench-running">
          <div className="spinner" />
          <span>{progress || '正在运行基准场景…'}</span>
        </div>
      )}
      {report && (
        <>
          <div className="bench-summary">
            总耗时 <b>{report.totalMs} ms</b> · 最终节点 <b>{report.finalNodes}</b>（叶 {report.finalLeaves}）·
            占用格 <b>{report.finalOccupied.toLocaleString()}</b> · 累计拆/并{' '}
            <b>
              {report.totalSplits}/{report.totalMerges}
            </b>
          </div>
          <pre className="bench-report">{text}</pre>
          <div className="modal-toolbar">
            <button
              className="mini-btn primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                } catch {
                  /* clipboard may be unavailable */
                }
              }}
            >
              {copied ? '已复制' : '复制报告'}
            </button>
            <span className="muted">基准工程已载入主视图，每个阶段都是可撤销的原子步骤，可在「历史」中整盒撤销。</span>
          </div>
        </>
      )}
    </ModalShell>
  );
}

export function HelpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <ModalShell title="使用与验证说明" onClose={onClose} wide>
      <div className="help-content">
        <h3>操作</h3>
        <ul>
          <li><b>旋转视角</b>：选择「旋转视角」工具后左键拖动；任何工具下都可按住 <kbd>右键</kbd> 或 <kbd>Shift+左键</kbd> 拖动旋转；滚轮缩放。</li>
          <li><b>点面增删</b>：射线取相机遇到的第一个实体格的进入面；删除命中格；增格写入该面的外邻格。射线同刻跨多面时按 X→Y→Z 确定显示面；起点在实体内会提示先离开；越出工作域不能补格。</li>
          <li><b>拖框填充 / 挖盒</b>：在实体格上按下并拖到目标格，范围按半开整数 <code>[lo, hi)</code> 写入；松开为一笔原子编辑。</li>
          <li><b>球形笔刷</b>：格心到给定中心距离 ≤ 半径的格纳入，与屏幕像素无关；拖动会合并为一次撤销。</li>
          <li><b>选材与涂色</b>：左侧选择材料；「材料涂色」对已有格换色，材料变化与占用变化分别计入历史。</li>
          <li><b>撤销/重做</b>：<kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Shift+Z</kbd>（或 <kbd>Ctrl+Y</kbd>），恢复全部材料与选中坐标。</li>
        </ul>
        <h3>虚构构建规则 · 支撑构建器（教学，非真实打印认证）</h3>
        <ul>
          <li>右侧「支撑构建」页：输入整数平台高度 <code>z0</code> 与最大支撑格数（预算），选择「低层共用」或「各自直柱」策略后生成。模型不得有格低于平台。</li>
          <li>承托规则：平台层格天然承托；其上每个模型格/支撑格必须在 <b>正下一层</b> 找到水平坐标相同或仅沿 X/Y 单轴移一格（<code>|dx|+|dy|≤1</code>）的非空格；不跨两层、不斜跨两轴。支撑只能放原空格、工作域内、不低于平台，且最终落到平台；源模型任何格都不会被删除。</li>
          <li>可拆性：模型不可穿越，空气与拟建支撑可移除；每个支撑格须能沿六邻经可移除空间到工作域边界（平台底面不是出口）。封在模型内部的不可拆支撑会被定位并使方案不合格。</li>
          <li>预算内找不到完整方案时只报「未找到」并给出搜索覆盖（处理层数、候选评估、需求闭合、部分支撑），<b>不谎称证明不存在</b>，也绝不只支撑部分模型就标合格。</li>
          <li>可拖分层预览层高、在 3D 视图或预览上点悬空格看它逐层落到平台的承托路径、单独隐藏模型只看支撑；面板显示预算/已用、悬空、接触模型格与不可拆位置。</li>
          <li>「确认」只锁定临时支撑、不改源；「撤销确认」只撤走临时支撑。源改、平台改或预算收紧会让旧方案转「待重算」。确认后可导出模型与支撑分开的逐层格清单，导出时按承托与可拆规则独立重读复验。</li>
        </ul>
        <h3>数据与验证</h3>
        <ul>
          <li>工程自动存入浏览器 IndexedDB；顶栏可立即保存、打开工程库、导出 / 导入 JSON。</li>
          <li>工程 JSON 包含坐标语义、工作域（32/64/128）、材料表与八叉树体积数据及逐格校验和；导入时全量校验，未知材料、越界结构、缺校验和或截断数据都会整体拒绝，不会半导入。</li>
          <li>右侧「截面」为只读逐层剖面（X/Y/Z，整数层），显示真实内部材料，不修改源体积；「结构」页给出真实节点/槽位、拆并计数与最近笔刷访问。</li>
          <li>顶栏「示例 → 128 性能基准」会执行：空域→64³ 实心盒→24³ 中心腔→反复补删单格→穿过域边界与盒面的球笔，并输出逐阶段代价报告。</li>
          <li>本地自动化验证：<code>npm test</code>（30 项核心/场景测试，含 128³ 与稠密数组逐格比对）、<code>npm run build</code>。</li>
        </ul>
      </div>
    </ModalShell>
  );
}
