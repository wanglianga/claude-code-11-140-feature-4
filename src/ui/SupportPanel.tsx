import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectController } from '../core/controller';
import {
  buildLayerManifest,
  collectModelCells,
  keySet,
  revalidateManifest,
  supportPathFor,
  SUPPORT_RULE_NOTICE,
  type SupportStrategy,
} from '../core/support';
import {
  buildSupportLayerImage,
  supportKindColor,
  SUPPORT_LAYER_LEGEND,
  type SupportLayerImage,
} from '../core/supportSection';
import type { Coord3 } from '../core/types';

interface SupportPanelProps {
  controller: ProjectController;
  z0: number;
  budget: number;
  strategy: SupportStrategy;
  previewLayer: number;
  layerOnly: boolean;
  modelHidden: boolean;
  inspectCell: Coord3 | null;
  inspectMode: boolean;
  onZ0Change: (z: number) => void;
  onBudgetChange: (b: number) => void;
  onStrategyChange: (s: SupportStrategy) => void;
  onPreviewLayerChange: (z: number) => void;
  onLayerOnlyChange: (v: boolean) => void;
  onToggleModelHidden: (v: boolean) => void;
  onInspectModeChange: (v: boolean) => void;
  onInspectCell: (c: Coord3 | null) => void;
  onToast: (message: string, kind?: 'info' | 'error' | 'success') => void;
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  idle: { text: '未生成', cls: 'sp-idle' },
  generating: { text: '生成中…', cls: 'sp-generating' },
  valid: { text: '合格（待确认）', cls: 'sp-valid' },
  failed: { text: '预算内未找到完整方案', cls: 'sp-failed' },
  stale: { text: '待重算（源/平台/预算已变化）', cls: 'sp-stale' },
  confirmed: { text: '已确认（临时支撑已锁定）', cls: 'sp-confirmed' },
};

export function SupportPanel(props: SupportPanelProps) {
  const {
    controller,
    z0,
    budget,
    strategy,
    previewLayer,
    layerOnly,
    modelHidden,
    inspectCell,
    inspectMode,
    onZ0Change,
    onBudgetChange,
    onStrategyChange,
    onPreviewLayerChange,
    onLayerOnlyChange,
    onToggleModelHidden,
    onInspectModeChange,
    onInspectCell,
    onToast,
  } = props;

  const session = controller.support;
  const S = controller.doc.domain.size;
  const minLayer = -S / 2;
  const maxLayer = S / 2 - 1;
  const genTokenRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<SupportLayerImage | null>(null);
  const [canvasSize, setCanvasSize] = useState(280);
  const [exportMsg, setExportMsg] = useState('');

  const status = STATUS_LABEL[session.status] ?? STATUS_LABEL.idle;
  const generating = session.status === 'generating';

  // 预览 Canvas 尺寸自适应。
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const update = (): void => setCanvasSize(Math.max(160, Math.floor(wrap.clientWidth)));
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  // 承托路径（基于当前真实方案格，独立于体积）。
  const modelKeys = useMemo(() => keySet(S, collectModelCells(controller.vol)), [controller, S, controller.volumeVersion]);
  const supportKeys = useMemo(() => keySet(S, session.supportCells), [session, S, session.supportCells]);
  const pathInfo = useMemo(() => {
    if (!inspectCell) return null;
    return supportPathFor(S, modelKeys, supportKeys, inspectCell, session.platformZ0);
  }, [inspectCell, S, modelKeys, supportKeys, session.platformZ0]);

  // 分层预览栅格（随体积/方案/层变化重建）。
  useEffect(() => {
    const img = buildSupportLayerImage(controller.vol, previewLayer, session.platformZ0, {
      supportCells: session.supportCells,
      contactCells: session.contactCells,
      trappedCells: session.trappedCells,
      hangingCells: session.hangingCells,
      pathCells: pathInfo?.path ?? [],
    });
    imageRef.current = img;
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, previewLayer, session, controller.volumeVersion, canvasSize, pathInfo]);

  function paint(): void {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const backing = Math.round(canvasSize * dpr);
    if (canvas.width !== backing || canvas.height !== backing) {
      canvas.width = backing;
      canvas.height = backing;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    const off = document.createElement('canvas');
    off.width = img.size;
    off.height = img.size;
    const octx = off.getContext('2d');
    if (octx) octx.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.size, img.size), 0, 0);
    ctx.clearRect(0, 0, canvasSize, canvasSize);
    ctx.drawImage(off, 0, 0, canvasSize, canvasSize);
    const cell = canvasSize / img.size;
    ctx.strokeStyle = 'rgba(148,163,184,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= img.size; i++) {
      const p = Math.round(i * cell) + 0.5;
      ctx.moveTo(p, 0);
      ctx.lineTo(p, canvasSize);
      ctx.moveTo(0, p);
      ctx.lineTo(canvasSize, p);
    }
    ctx.stroke();
  }

  // 异步生成：占 generating 状态后让一帧，再执行同步搜索（大模型也不阻塞过久）。
  const runGenerate = (): void => {
    if (z0 < minLayer || z0 > maxLayer) {
      onToast(`平台 z0 必须在工作域 [${minLayer}, ${maxLayer}] 内`, 'error');
      return;
    }
    const below = controller.vol;
    let hasBelow = false;
    for (const c of collectModelCells(below)) {
      if (c[2] < z0) {
        hasBelow = true;
        break;
      }
    }
    if (hasBelow) {
      onToast(`存在低于平台 z0=${z0} 的模型格，规则 R1 禁止；请抬高平台或修改模型`, 'error');
    }
    const token = controller.startSupportGeneration(z0, budget, strategy);
    genTokenRef.current = token;
    window.setTimeout(() => {
      if (genTokenRef.current !== token) return;
      const report = controller.finishSupportGeneration(token);
      if (!report) return;
      if (report.ok) onToast(report.reason, 'success');
      else onToast(`${report.reason}`, 'error');
    }, 30);
  };

  const cancelGenerate = (): void => {
    if (genTokenRef.current !== null) controller.cancelSupportGeneration(genTokenRef.current);
    genTokenRef.current = null;
  };

  const doExport = (): void => {
    if (session.status !== 'valid' && session.status !== 'confirmed') {
      onToast('只有合格/已确认方案才能导出逐层清单', 'error');
      return;
    }
    const report = {
      ok: true,
      status: 'valid' as const,
      strategy: session.strategy,
      platformZ0: session.platformZ0,
      budget: session.budget,
      supportCells: session.supportCells,
      hangingCells: session.hangingCells,
      contactCells: session.contactCells,
      trappedCells: session.trappedCells,
      violations: [],
      reasonCode: 'ok' as const,
      reason: session.reason,
      coverage: session.coverage,
    };
    const manifest = buildLayerManifest(controller.vol, report, new Date().toISOString());
    const recheck = revalidateManifest(controller.vol, manifest);
    if (!recheck.ok) {
      onToast(`独立重读复验未通过，已阻止导出：${recheck.violations[0]?.message ?? ''}`, 'error');
      return;
    }
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `support-layers-z${session.platformZ0}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setExportMsg(
      `已导出模型/支撑分开的逐层清单（模型 ${manifest.modelCellCount} 格 · 支撑 ${manifest.supportCellCount} 格），独立重读复验通过`,
    );
    onToast('逐层清单导出成功，已按承托+可拆规则独立重读复验', 'success');
  };

  const layerModel = useMemo(() => {
    let m = 0;
    let sup = 0;
    for (const c of collectModelCells(controller.vol)) if (c[2] === previewLayer) m++;
    for (const c of session.supportCells) if (c[2] === previewLayer) sup++;
    return { m, sup };
  }, [controller, previewLayer, session]);

  return (
    <div className="support-panel">
      <div className="support-notice">⚠ {SUPPORT_RULE_NOTICE}</div>

      <div className="support-params">
        <label className="sp-field">
          <span>平台 z0（整数）</span>
          <input
            type="number"
            value={z0}
            min={minLayer}
            max={maxLayer}
            onChange={(e) => onZ0Change(Number(e.target.value))}
            disabled={generating}
          />
        </label>
        <label className="sp-field">
          <span>最大支撑格数（预算）</span>
          <input
            type="number"
            value={budget}
            min={0}
            max={S * S * S}
            onChange={(e) => onBudgetChange(Math.max(0, Number(e.target.value)))}
            disabled={generating}
          />
        </label>
        <label className="sp-field">
          <span>生成策略</span>
          <select value={strategy} onChange={(e) => onStrategyChange(e.target.value as SupportStrategy)} disabled={generating}>
            <option value="shared">低层共用（省格）</option>
            <option value="direct">各自直柱</option>
          </select>
        </label>
      </div>

      <div className="support-actions">
        <button className="mini-btn primary" onClick={runGenerate} disabled={generating}>
          {generating ? '搜索中…' : '生成支撑方案'}
        </button>
        <button className="mini-btn" onClick={cancelGenerate} disabled={!generating}>
          取消（不改源）
        </button>
        <button
          className="mini-btn"
          onClick={() => controller.confirmSupport() && onToast('方案已确认；确认只锁定临时支撑，未改源模型', 'success')}
          disabled={session.status !== 'valid'}
        >
          确认
        </button>
        <button
          className="mini-btn danger"
          onClick={() => {
            controller.revokeSupport();
            onInspectCell(null);
            onToast('已撤销确认并撤走全部临时支撑；源模型一格未动', 'info');
          }}
          disabled={session.status !== 'confirmed' && session.status !== 'valid' && session.supportCells.length === 0}
        >
          撤销确认（只撤支撑）
        </button>
        <button className="mini-btn" onClick={doExport} disabled={session.status !== 'valid' && session.status !== 'confirmed'}>
          导出逐层清单
        </button>
      </div>

      <div className={`support-status ${status.cls}`}>
        状态：{status.text}
        {session.reason && <div className="sp-reason">{session.reason}</div>}
      </div>

      <div className="support-metrics">
        <div className="sp-metric">
          <span className="sp-metric-label">预算 / 已用</span>
          <span className="sp-metric-value">
            {session.budget} / <b>{session.supportCells.length}</b>
          </span>
        </div>
        <div className="sp-metric">
          <span className="sp-metric-label">悬空模型格</span>
          <span className="sp-metric-value warn">{session.hangingCells.length}</span>
        </div>
        <div className="sp-metric">
          <span className="sp-metric-label">接触模型支撑</span>
          <span className="sp-metric-value">{session.contactCells.length}</span>
        </div>
        <div className="sp-metric">
          <span className="sp-metric-label">不可拆位置</span>
          <span className={`sp-metric-value ${session.trappedCells.length ? 'bad' : ''}`}>{session.trappedCells.length}</span>
        </div>
      </div>

      <div className="support-toggles">
        <label className="check-row">
          <input type="checkbox" checked={modelHidden} onChange={(e) => onToggleModelHidden(e.target.checked)} />
          隐藏源模型，只看支撑
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={inspectMode}
            onChange={(e) => {
              onInspectModeChange(e.target.checked);
              if (!e.target.checked) onInspectCell(null);
            }}
          />
          承托路径检查（在 3D 视图或下方预览点悬空格）
        </label>
      </div>

      <div className="support-preview-head">
        <span>分层预览（俯视 XY，z 层）</span>
        <span className="sp-layer-count">
          本层 模型 {layerModel.m} · 支撑 {layerModel.sup}
        </span>
      </div>
      <label className="check-row sp-layer-only">
        <input type="checkbox" checked={layerOnly} onChange={(e) => onLayerOnlyChange(e.target.checked)} />
        3D 视图仅显示当前层支撑（关闭则显示完整支撑结构）
      </label>
      <div className="slice-row">
        <button className="mini-btn" onClick={() => onPreviewLayerChange(Math.max(minLayer, previewLayer - 1))}>
          ◀
        </button>
        <input
          type="range"
          min={minLayer}
          max={maxLayer}
          step={1}
          value={previewLayer}
          onChange={(e) => onPreviewLayerChange(Number(e.target.value))}
          className="slice-slider"
          aria-label="支撑预览层"
        />
        <button className="mini-btn" onClick={() => onPreviewLayerChange(Math.min(maxLayer, previewLayer + 1))}>
          ▶
        </button>
        <span className="slice-value">z={previewLayer}</span>
      </div>
      <div className="section-canvas-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="section-canvas"
          style={{ width: canvasSize, height: canvasSize }}
          onClick={(e) => {
            const img = imageRef.current;
            const canvas = canvasRef.current;
            if (!img || !canvas) return;
            const rect = canvas.getBoundingClientRect();
            const u = Math.floor(((e.clientX - rect.left) / rect.width) * img.size);
            const v = Math.floor(((e.clientY - rect.top) / rect.height) * img.size);
            if (u < 0 || v < 0 || u >= img.size || v >= img.size) return;
            onInspectCell(img.coordAtPixel(u, v));
          }}
        />
      </div>
      <div className="sp-legend">
        {SUPPORT_LAYER_LEGEND.map((l) => (
          <span key={l.kind} className="sp-legend-item">
            <i className="sp-swatch" style={{ background: supportKindColor(l.kind) }} />
            {l.label}
          </span>
        ))}
      </div>

      {pathInfo && inspectCell && (
        <div className="sp-path">
          <div className="sp-path-head">
            格 ({inspectCell.join(', ')}) 的逐层承托路径
            {pathInfo.broken ? <span className="bad"> · 路径中断于 ({pathInfo.missingAt?.join(', ')})</span> : <span className="good"> · 已落到平台 z={session.platformZ0}</span>}
          </div>
          <div className="sp-path-list">
            {pathInfo.path.map((c, i) => (
              <span key={i} className="sp-path-cell">
                {c.join(',')}
                {i < pathInfo.path.length - 1 ? ' ↓' : ''}
              </span>
            ))}
          </div>
        </div>
      )}

      {session.violations.length > 0 && (
        <div className="sp-violations">
          <div className="sp-violations-head">未满足 / 不可拆位置（{session.violations.length}）</div>
          <div className="sp-violation-list">
            {session.violations.slice(0, 40).map((v, i) => (
              <button
                key={i}
                className="sp-violation"
                onClick={() => onInspectCell([v.cell[0], v.cell[1], v.cell[2]])}
                title="点击定位该格"
              >
                <span className={`sp-vcode sp-v-${v.code}`}>{v.code}</span>
                <span className="sp-vmsg">({v.cell.join(', ')}) {v.message}</span>
              </button>
            ))}
            {session.violations.length > 40 && <div className="muted">其余 {session.violations.length - 40} 项略</div>}
          </div>
        </div>
      )}

      <div className="sp-coverage">
        <div className="sp-coverage-head">搜索覆盖证据（失败时不谎称证明不存在）</div>
        <div className="sp-coverage-grid">
          <span>处理层数 {session.coverage.levelsProcessed}</span>
          <span>候选评估 {session.coverage.candidatePositionsEvaluated}</span>
          <span>
            需求闭合 {session.coverage.demandsResolved}/{session.coverage.demandsTotal}
          </span>
          <span>迭代 {session.coverage.iterations}</span>
          <span>已放部分支撑 {session.coverage.partialSupport.length}</span>
        </div>
      </div>

      {exportMsg && <div className="sp-export-msg good">{exportMsg}</div>}
    </div>
  );
}
