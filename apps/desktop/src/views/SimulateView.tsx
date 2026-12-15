import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColorBlock } from '@aemb/core';
import { useProjectStats, useWorkspace } from '../state/workspace';
import { StitchCanvas } from '../components/StitchCanvas';
import { Badge, Button, EmptyState, Panel, ProgressBar, Segmented, Stat, Toggle } from '../components/Controls';
import { Icon } from '../components/Icons';
import { estimateSewSeconds, estimateThreadMm, formatDuration, formatMm, formatNumber, percent, threadHex } from '../lib/format';

type Speed = 'slow' | 'normal' | 'fast';

export function SimulateView(): JSX.Element {
  const state = useWorkspace();
  const { project, busy, progress: digitizeProgress, quality, warnings, run } = state;
  const stats = useProjectStats();
  const [progress, setProgress] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>('normal');
  const [showJumps, setShowJumps] = useState(true);
  const [zoomLabel, setZoomLabel] = useState('fit');
  const frameRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(0);

  const stitches = project.stitches;
  const hasStitches = stitches.length > 0;

  const blockLegend = useMemo(
    () =>
      project.colorBlocks.map((block: ColorBlock) => ({
        block,
        hex: threadHex(project.embroidery.threadPalette, block.threadColorId),
        name: project.embroidery.threadPalette.find((thread) => thread.id === block.threadColorId)?.name ?? block.threadColorId,
      })),
    [project.colorBlocks, project.embroidery.threadPalette],
  );

  const typeCounts = useMemo(() => {
    const counts = { normal: 0, jump: 0, trim: 0, 'color-change': 0 } as Record<string, number>;
    for (const stitch of stitches) counts[stitch.kind] = (counts[stitch.kind] ?? 0) + 1;
    return counts;
  }, [stitches]);

  useEffect(() => {
    if (!playing || !hasStitches) return;
    const multiplier = speed === 'slow' ? 0.4 : speed === 'fast' ? 3 : 1;
    const durationMs = Math.max(1500, estimateSewSeconds(stats.stats) * 1000) / multiplier;
    lastTickRef.current = performance.now();
    const tick = (now: number) => {
      const delta = now - lastTickRef.current;
      lastTickRef.current = now;
      setProgress((value) => {
        const next = value + delta / durationMs;
        if (next >= 1) {
          setPlaying(false);
          return 1;
        }
        return next;
      });
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [playing, speed, stats.stats, hasStitches]);

  const currentStitchIndex = Math.min(stitches.length, Math.floor(progress * stitches.length));

  return (
    <div className="view-grid view-grid--simulate">
      <aside className="view-column view-column--left">
        <Panel title="播放" subtitle={hasStitches ? `${formatNumber(stitches.length)} 针 · ${formatDuration(estimateSewSeconds(stats.stats))}` : '尚未制版'}>
          <div className="stack">
            <div className="button-row">
              <Button
                variant="gold"
                onClick={() => {
                  if (!hasStitches) return;
                  if (!playing && progress >= 1) setProgress(0);
                  setPlaying((value) => !value);
                }}
                disabled={!hasStitches}
              >
                <Icon name={playing ? 'minus' : 'play'} /> {playing ? '暂停' : progress >= 1 ? '重新播放' : '播放'}
              </Button>
              <Button variant="secondary" onClick={() => { setPlaying(false); setProgress(1); }} disabled={!hasStitches}>
                显示完成
              </Button>
              <Button variant="ghost" onClick={() => { setPlaying(false); setProgress(0); }} disabled={!hasStitches}>
                回到起点
              </Button>
            </div>
            <div className="slider-row">
              <input
                type="range"
                min={0}
                max={1000}
                value={Math.round(progress * 1000)}
                onChange={(event) => {
                  setPlaying(false);
                  setProgress(Number(event.target.value) / 1000);
                }}
                disabled={!hasStitches}
              />
              <span className="slider-value">{percent(progress)}</span>
            </div>
            <div className="kv">
              <span>当前针号</span>
              <strong>{formatNumber(currentStitchIndex)} / {formatNumber(stitches.length)}</strong>
            </div>
            <Segmented<Speed>
              value={speed}
              options={[
                { value: 'slow', label: '慢速' },
                { value: 'normal', label: '标准' },
                { value: 'fast', label: '快速' },
              ]}
              onChange={setSpeed}
              ariaLabel="模拟速度"
            />
            <Toggle checked={showJumps} onChange={setShowJumps} label="显示跳针路径" />
            <div className="button-row">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  const next = zoomLabel === 'fit' ? 'detail' : 'fit';
                  setZoomLabel(next);
                  setProgress(next === 'detail' ? 0.55 : 1);
                }}
              >
                <Icon name="grid" /> {zoomLabel === 'fit' ? '查看局部' : '返回全景'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void state.actions.digitize().then(() => setProgress(1))} disabled={busy !== null}>
                <Icon name="refresh" /> 重新制版
              </Button>
            </div>
            {busy === 'digitize' ? <ProgressBar value={digitizeProgress} label="制版中…" /> : null}
          </div>
        </Panel>

        <Panel title="针迹构成">
          <div className="stack">
            <div className="type-list">
              {[
                { key: 'normal', label: '普通针迹', color: '#d8e3f2' },
                { key: 'jump', label: '跳针', color: '#7cc4ff' },
                { key: 'trim', label: '剪线', color: '#ff6b6b' },
                { key: 'color-change', label: '换色', color: '#ffd166' },
              ].map((row) => (
                <div key={row.key} className="type-row">
                  <span className="type-dot" style={{ background: row.color }} />
                  <span>{row.label}</span>
                  <strong>{formatNumber(typeCounts[row.key] ?? 0)}</strong>
                </div>
              ))}
            </div>
            {run ? (
              <div className="hint-block">
                <Icon name="info" />
                <p>
                  引擎 {run.engineId} {run.engineVersion} · 耗时 {formatNumber(run.durationMs)} ms · 确定性指纹 {run.fingerprint?.slice(0, 12) ?? '—'}
                </p>
              </div>
            ) : null}
          </div>
        </Panel>
      </aside>

      <section className="view-column view-column--center">
        {hasStitches ? (
          <div className="stitch-stage">
            <StitchCanvas project={project} progress={progress} showJumps={showJumps} />
            <div className="playback-badge">
              <span className={`dot ${playing ? 'dot--ok' : 'dot--idle'}`} />
              {playing ? '模拟中' : progress >= 1 ? '已绣完' : '已暂停'}
              <span className="muted">· {percent(progress)}</span>
            </div>
          </div>
        ) : (
          <div className="stitch-stage stitch-stage--empty">
            <EmptyState
              title="还没有针迹"
              description="先在设计页完成一键制版，再回到这里查看真实顺序的针迹模拟。"
              action={
                <Button variant="gold" onClick={() => state.actions.setView('design')}>
                  <Icon name="needle" /> 去制版
                </Button>
              }
            />
          </div>
        )}
      </section>

      <aside className="view-column view-column--right">
        <Panel title="统计数据" subtitle="全部由针迹序列直接计算">
          <div className="stat-grid">
            <Stat label="针数" value={formatNumber(stitches.length)} />
            <Stat label="跳针" value={formatNumber(typeCounts.jump ?? 0)} />
            <Stat label="换色" value={formatNumber(project.colorBlocks.length)} />
            <Stat label="耗时" value={formatDuration(estimateSewSeconds(stats.stats))} />
          </div>
          <div className="kv-list">
            <div className="kv"><span>绣线长度</span><strong>{formatMm(estimateThreadMm(stats.stats))}</strong></div>
            <div className="kv"><span>最大针长</span><strong>{formatMm(stats.stats.normalLength.max)}</strong></div>
            <div className="kv"><span>设计尺寸</span><strong>{project.design.canvas.widthMm} × {project.design.canvas.heightMm} mm</strong></div>
            <div className="kv"><span>绣线色数</span><strong>{project.colorBlocks.length} 块</strong></div>
          </div>
        </Panel>

        <Panel title="颜色块顺序" subtitle="换色顺序来自制版结果，不来自图层顺序">
          {blockLegend.length === 0 ? (
            <EmptyState title="暂无颜色块" description="制版成功后按顺序显示每个颜色块。" />
          ) : (
            <ol className="block-list">
              {blockLegend.map(({ block, hex, name }, index) => (
                <li key={`${block.index}-${block.threadColorId}`}>
                  <span className="block-index">{index + 1}</span>
                  <span className="swatch-dot" style={{ background: hex }} />
                  <span className="block-name">{name}</span>
                  <span className="block-range">
                    {formatNumber(block.startStitch)}–{formatNumber(block.endStitch)}
                  </span>
                  <Badge tone={block.stitchCount > 0 ? 'ok' : 'warn'}>{formatNumber(block.stitchCount)} 针</Badge>
                </li>
              ))}
            </ol>
          )}
        </Panel>

        <Panel title="检查提示" subtitle={quality ? `质量分 ${quality.score}` : '尚未生成报告'}>
          {warnings.length > 0 ? (
            <ul className="note-list note-list--warn">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : (
            <p className="muted small">制版与检查过程没有额外提示。</p>
          )}
          <Button variant="ghost" size="sm" onClick={() => state.actions.setView('export')}>
            <Icon name="download" /> 去导出
          </Button>
        </Panel>
      </aside>
    </div>
  );
}
