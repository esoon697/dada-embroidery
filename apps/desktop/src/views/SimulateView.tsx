import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAYBACK_BASE_DURATION_MS,
  advancePlaybackCursor,
  buildPlaybackIndex,
  findColorBlockAt,
  findNextColorBlock,
  findObjectSpanAt,
  lastEventAtOrBefore,
  normalCountInRange,
  visualElapsedMs,
  type PlaybackEvent,
  type PlaybackStatus,
} from '@aemb/core';
import { useProjectStats, useWorkspace } from '../state/workspace';
import { DesignCanvas } from '../components/DesignCanvas';
import { StitchCanvas } from '../components/StitchCanvas';
import { Badge, Button, EmptyState, Segmented } from '../components/Controls';
import { Icon } from '../components/Icons';
import { estimateSewSeconds, formatDuration, formatNumber, threadHex } from '../lib/format';

type PlayerViewMode = 'shape' | 'thread' | 'stitch';

const SPEED_OPTIONS = [0.25, 0.5, 1, 2, 4, 8] as const;

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const STATUS_LABEL: Record<PlaybackStatus, string> = {
  idle: '就绪',
  playing: '播放中',
  paused: '已暂停',
  stopped: '已停止',
  completed: '播放完成',
};

const STITCH_KIND_LABEL: Record<string, string> = {
  normal: '普通针',
  jump: '跳针',
  trim: '剪线',
  'color-change': '换色',
  stop: '停机',
  end: '结束',
};

const EVENT_TONE: Record<PlaybackEvent['type'], string> = {
  jump: 'evt-jump',
  trim: 'evt-trim',
  stop: 'evt-stop',
  colorChange: 'evt-color',
  objectStart: 'evt-object-start',
  objectEnd: 'evt-object-end',
};

export function SimulateView(): JSX.Element {
  const state = useWorkspace();
  const { project, busy, quality, warnings, run, stitchStale } = state;
  const stats = useProjectStats();
  const stitches = project.stitches;
  const total = stitches.length;
  const hasStitches = total > 0;
  const stale = Boolean(stitchStale);
  const canPlay = hasStitches && !stale;

  const [cursor, setCursor] = useState(() => project.stitches.length);
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [viewMode, setViewMode] = useState<PlayerViewMode>('stitch');
  const [infoOpen, setInfoOpen] = useState(false);
  const [range, setRange] = useState<{ start: number; end: number; label: string } | null>(null);
  const [speedMode, setSpeedMode] = useState<'0.25' | '0.5' | '1' | '2' | '4' | '8' | 'custom'>('1');
  const [customSpeed, setCustomSpeed] = useState('2');
  const [showJumps, setShowJumps] = useState(true);
  const [showUnderlay, setShowUnderlay] = useState(true);
  const [showNeedlePoints, setShowNeedlePoints] = useState(false);
  const [showOutlines, setShowOutlines] = useState(false);
  const [showDirections, setShowDirections] = useState(false);
  const [localView, setLocalView] = useState(false);

  const cursorRef = useRef(cursor);
  const floatRef = useRef(cursor);
  const playbackIndex = useMemo(
    () => buildPlaybackIndex(stitches, project.colorBlocks),
    [project.colorBlocks, stitches],
  );
  const lastIndexRef = useRef(playbackIndex);
  const effectiveSpeed = useMemo(() => {
    if (speedMode !== 'custom') return Number(speedMode);
    const parsed = Number(customSpeed);
    return Number.isFinite(parsed) ? Math.min(16, Math.max(0.1, parsed)) : 1;
  }, [customSpeed, speedMode]);
  const clock = useMemo(
    () => ({ baseDurationMs: PLAYBACK_BASE_DURATION_MS, speed: effectiveSpeed, totalStitches: total }),
    [effectiveSpeed, total],
  );

  const currentIndex = cursor > 0 ? Math.min(total - 1, cursor - 1) : -1;
  const currentStitch = currentIndex >= 0 ? stitches[currentIndex] ?? null : null;
  const previousStitch = cursor > 1 ? stitches[cursor - 2] ?? null : null;
  const nextStitch = cursor < total ? stitches[cursor] ?? null : null;
  const currentBlock = currentIndex >= 0 ? findColorBlockAt(currentIndex, project.colorBlocks) : null;
  const nextBlock = findNextColorBlock(currentIndex, project.colorBlocks);
  const currentSpan = currentIndex >= 0 ? findObjectSpanAt(currentIndex, playbackIndex.objectSpans) : null;
  const currentDesignObject = currentSpan
    ? project.design.objects.find((object) => object.id === currentSpan.objectId) ?? null
    : null;
  const currentEmbroidery = currentDesignObject
    ? project.embroidery.objects.find((item) => item.designObjectId === currentDesignObject.id) ?? null
    : null;
  const lastEvent = lastEventAtOrBefore(currentIndex, playbackIndex.events);
  const currentBlockNormal = currentBlock
    ? normalCountInRange(playbackIndex.normalPrefix, currentBlock.startStitch, Math.min(cursor, currentBlock.endStitch + 1))
    : 0;
  const currentBlockTotalNormal = currentBlock
    ? normalCountInRange(playbackIndex.normalPrefix, currentBlock.startStitch, currentBlock.endStitch + 1)
    : 0;
  const activeBoundary = cursor;
  const visualElapsed = visualElapsedMs(activeBoundary, clock);
  const visualTotal = visualElapsedMs(total, clock);
  const visualRemaining = Math.max(0, visualTotal - visualElapsed);
  const realEstimateSeconds = estimateSewSeconds(stats.stats);
  const blockName = (threadColorId: string | undefined): string => {
    if (!threadColorId) return '—';
    return project.embroidery.threadPalette.find((thread) => thread.id === threadColorId)?.name ?? threadColorId;
  };
  const blockHex = (threadColorId: string | undefined): string =>
    threadColorId ? threadHex(project.embroidery.threadPalette, threadColorId) : '#8b98a8';

  // Reset playback when the stitch plan changes (new digitize, undo, open project).
  useEffect(() => {
    if (lastIndexRef.current === playbackIndex) return;
    lastIndexRef.current = playbackIndex;
    cursorRef.current = total;
    floatRef.current = total;
    setCursor(total);
    setStatus('idle');
    setRange(null);
    setLocalView(false);
  }, [playbackIndex, total]);

  // Stale or missing stitches must not keep playing the old plan.
  useEffect(() => {
    if ((stale || !hasStitches) && status === 'playing') {
      setStatus('paused');
    }
  }, [hasStitches, stale, status]);

  // Entering playback automatically expands the info panel; user can collapse it at any time.
  useEffect(() => {
    if (status === 'playing') setInfoOpen(true);
  }, [status]);

  // Playback clock: cursor is derived from real elapsed wall time and speed; the
  // renderer always draws every stitch up to the cursor (no random skipping).
  useEffect(() => {
    if (status !== 'playing' || !canPlay) return undefined;
    const startBound = range?.start ?? 0;
    const endBound = range?.end ?? total;
    if (endBound <= startBound) return undefined;
    if (floatRef.current < startBound || floatRef.current >= endBound) {
      floatRef.current = startBound;
      cursorRef.current = startBound;
      setCursor(startBound);
    }
    let lastTick = performance.now();
    let frame = 0;
    const tick = (now: number): void => {
      const delta = now - lastTick;
      lastTick = now;
      const next = advancePlaybackCursor(floatRef.current, delta, clock, endBound);
      floatRef.current = next;
      const nextCursor = Math.min(endBound, Math.floor(next));
      if (nextCursor !== cursorRef.current) {
        cursorRef.current = nextCursor;
        setCursor(nextCursor);
      }
      if (next >= endBound) {
        cursorRef.current = endBound;
        setCursor(endBound);
        setStatus('completed');
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [canPlay, clock, range, status, total]);

  const setCursorValue = (value: number): void => {
    const clamped = Math.max(0, Math.min(total, Math.round(value)));
    cursorRef.current = clamped;
    floatRef.current = clamped;
    setCursor(clamped);
  };

  const seek = (value: number): void => {
    if (!hasStitches) return;
    const clamped = Math.max(0, Math.min(total, Math.round(value)));
    if (range && (clamped < range.start || clamped > range.end)) setRange(null);
    setCursorValue(clamped);
    if (status === 'playing') setStatus('paused');
    else if (status === 'completed') setStatus('paused');
  };

  const step = (delta: number): void => {
    if (!canPlay) return;
    if (status === 'playing') setStatus('paused');
    else if (status === 'completed') setStatus('paused');
    setCursorValue(cursorRef.current + delta);
  };

  const startPlaying = (): void => {
    if (!canPlay) return;
    const startBound = range?.start ?? 0;
    const endBound = range?.end ?? total;
    let from = cursorRef.current;
    if (from < startBound || from >= endBound) from = startBound;
    setCursorValue(from);
    setStatus('playing');
  };

  const togglePlay = (): void => {
    if (status === 'playing') setStatus('paused');
    else startPlaying();
  };

  const stop = (): void => {
    setStatus('stopped');
    setRange(null);
    setCursorValue(0);
  };

  const replay = (): void => {
    if (!canPlay) return;
    const startBound = range?.start ?? 0;
    setCursorValue(startBound);
    setStatus('playing');
  };

  const jumpToStart = (): void => {
    seek(0);
  };

  const jumpToEnd = (): void => {
    seek(total);
  };

  const jumpToThreadStart = (): void => {
    if (!currentBlock) return;
    seek(currentBlock.startStitch + 1);
  };

  const playRange = (start: number, end: number, label: string): void => {
    if (!canPlay || end <= start) return;
    const clampedStart = Math.max(0, Math.min(total, start));
    const clampedEnd = Math.max(clampedStart, Math.min(total, end));
    setRange({ start: clampedStart, end: clampedEnd, label });
    setCursorValue(clampedStart);
    setStatus('playing');
  };

  const playFromCurrentObject = (): void => {
    if (!canPlay || !currentSpan) return;
    setRange(null);
    // Start immediately before the object's first stitch; the first playback
    // tick then executes that stitch. This never skips or resets to the design start.
    setCursorValue(currentSpan.startStitch);
    setStatus('playing');
  };

  const playOnlyCurrentObject = (): void => {
    if (!currentSpan) return;
    playRange(currentSpan.startStitch, currentSpan.endStitch + 1, `只播放对象：${currentDesignObject?.name ?? currentSpan.objectId}`);
  };

  const playOnlyCurrentBlock = (): void => {
    if (!currentBlock) return;
    playRange(currentBlock.startStitch, currentBlock.endStitch + 1, `只播放颜色块：${blockName(currentBlock.threadColorId)}`);
  };

  const clearRange = (): void => {
    setRange(null);
    if (status === 'completed') setStatus('paused');
  };

  // Playback keyboard shortcuts (captured so editor shortcuts do not fire).
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        tag === 'button' ||
        tag === 'a' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (document.querySelector('.modal-backdrop')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.code === 'Space') {
        event.preventDefault();
        event.stopImmediatePropagation();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopImmediatePropagation();
        step(event.shiftKey ? -10 : -1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopImmediatePropagation();
        step(event.shiftKey ? 10 : 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        event.stopImmediatePropagation();
        jumpToStart();
      } else if (event.key === 'End') {
        event.preventDefault();
        event.stopImmediatePropagation();
        jumpToEnd();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (status === 'playing') setStatus('paused');
        state.actions.setView('editor');
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
    // Cursor changes every playback frame; handlers read cursorRef instead, so the
    // listener is only refreshed when transport-affecting state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPlay, hasStitches, range, stale, status, total, state.actions]);

  const timelineEvents = useMemo(() => {
    const events = playbackIndex.events;
    if (events.length <= 320) return events;
    const stride = Math.ceil(events.length / 320);
    return events.filter((_, index) => index % stride === 0);
  }, [playbackIndex.events]);

  const eventList = useMemo(() => {
    const events = playbackIndex.events;
    if (events.length <= 400) return events;
    const stride = Math.ceil(events.length / 400);
    return events.filter((_, index) => index % stride === 0);
  }, [playbackIndex.events]);

  const localFocus = localView && currentStitch ? { x: currentStitch.x, y: currentStitch.y } : null;

  if (!hasStitches) {
    return (
      <div className="player-shell player-shell--empty">
        <EmptyState
          title="还没有针迹"
          description="先在编辑或设计页完成制版，再回到这里按真实针迹顺序播放。"
          action={
            <Button variant="gold" onClick={() => state.actions.setView('design')}>
              <Icon name="needle" /> 去设计制版
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="player-shell">
      <header className="player-toolbar">
        <div className="button-row">
          <Segmented<PlayerViewMode>
            value={viewMode}
            options={[
              { value: 'shape', label: 'Shapes' },
              { value: 'thread', label: 'Thread' },
              { value: 'stitch', label: 'Stitch Lines' },
            ]}
            onChange={(value) => setViewMode(value)}
            ariaLabel="播放视图模式"
          />
          <span className="muted small">
            {viewMode === 'shape'
              ? '完整设计形状'
              : viewMode === 'thread'
                ? '按线程颜色显示'
                : '真实针迹逐针播放'}
          </span>
        </div>
        <div className="button-row">
          <Badge tone={stale ? 'warn' : 'ok'}>{stale ? '针迹已过期' : '针迹已同步'}</Badge>
          <Badge tone={infoOpen ? 'info' : 'neutral'}>{STATUS_LABEL[status]}</Badge>
          <Button size="sm" variant="ghost" onClick={() => state.actions.setView('editor')} title="退出播放模式 (Esc)">
            <Icon name="editor" /> 返回编辑
          </Button>
        </div>
      </header>

      <div className="player-stage stitch-stage">
        {viewMode === 'stitch' ? (
          <StitchCanvas
            project={project}
            progress={total > 0 ? cursor / total : 0}
            showJumps={showJumps}
            showUnderlay={showUnderlay}
            showNeedlePoints={showNeedlePoints}
            showOutlines={showOutlines}
            showDirections={showDirections}
            zoom={localView ? 2.4 : 1}
            center={localFocus}
          />
        ) : (
          <div className="player-design-stage">
            <DesignCanvas
              project={project}
              selectedId={state.selectedId}
              selectedIds={state.selectedIds}
              readOnly
              showGrid={true}
              colorMode={viewMode === 'thread' ? 'thread' : 'fill'}
              onSelect={(id) => state.actions.setSelected(id)}
            />
          </div>
        )}

        {viewMode === 'stitch' ? (
          <div className="player-options" role="toolbar" aria-label="针迹显示选项">
            <button type="button" className={showNeedlePoints ? 'player-chip is-active' : 'player-chip'} onClick={() => setShowNeedlePoints((value) => !value)}>
              针点
            </button>
            <button type="button" className={showJumps ? 'player-chip is-active' : 'player-chip'} onClick={() => setShowJumps((value) => !value)}>
              跳线/连接
            </button>
            <button type="button" className={showOutlines ? 'player-chip is-active' : 'player-chip'} onClick={() => setShowOutlines((value) => !value)}>
              对象轮廓
            </button>
            <button type="button" className={showDirections ? 'player-chip is-active' : 'player-chip'} onClick={() => setShowDirections((value) => !value)}>
              针迹方向
            </button>
            <button type="button" className={showUnderlay ? 'player-chip is-active' : 'player-chip'} onClick={() => setShowUnderlay((value) => !value)}>
              打底
            </button>
            <span className="player-chip-sep" />
            <button
              type="button"
              className={localView ? 'player-chip is-active' : 'player-chip'}
              onClick={() => setLocalView((value) => !value)}
              title="以当前针位为中心 2.4× 放大"
            >
              {localView ? '返回全景' : '放大当前针位'}
            </button>
          </div>
        ) : null}

        <div className="playback-badge">
          <span className={`dot ${status === 'playing' ? 'dot--ok' : 'dot--idle'}`} />
          {STATUS_LABEL[status]}
          <span className="muted">· {formatNumber(cursor)} / {formatNumber(total)} 针</span>
          {range ? <span className="player-range-badge">{range.label}</span> : null}
        </div>

        {(stale || busy === 'digitize') ? (
          <div className="player-blocker">
            <div className="player-blocker-card">
              <Icon name="alert" size={26} />
              <h3>{busy === 'digitize' ? '正在重新制版…' : '当前针迹已过期'}</h3>
              <p>
                {busy === 'digitize'
                  ? '制版完成后会重建播放索引。'
                  : '设计或参数在最近一次制版后发生了修改。不能继续把旧结果当作最新针迹播放，请先重新制版。'}
              </p>
              <Button variant="gold" onClick={() => void state.actions.digitize()} disabled={busy !== null}>
                <Icon name="needle" /> {busy === 'digitize' ? '制版中…' : '重新制版'}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <section className="player-controls">
        <div className="player-transport">
          <button type="button" className="player-btn" title="回到开头 (Home)" onClick={jumpToStart} disabled={!canPlay}>
            |◀
          </button>
          <button type="button" className="player-btn" title="后退 100 针" onClick={() => step(-100)} disabled={!canPlay}>
            ◀100
          </button>
          <button type="button" className="player-btn" title="后退 10 针 (Shift+←)" onClick={() => step(-10)} disabled={!canPlay}>
            ◀10
          </button>
          <button type="button" className="player-btn" title="后退 1 针 (←)" onClick={() => step(-1)} disabled={!canPlay}>
            ◀1
          </button>
          <button type="button" className="player-btn player-btn--primary" title="播放 / 暂停 (Space)" onClick={togglePlay} disabled={!canPlay}>
            <Icon name={status === 'playing' ? 'minus' : 'play'} size={15} /> {status === 'playing' ? '暂停' : '播放'}
          </button>
          <button type="button" className="player-btn" title="前进 1 针 (→)" onClick={() => step(1)} disabled={!canPlay}>
            1▶
          </button>
          <button type="button" className="player-btn" title="前进 10 针 (Shift+→)" onClick={() => step(10)} disabled={!canPlay}>
            10▶
          </button>
          <button type="button" className="player-btn" title="前进 100 针" onClick={() => step(100)} disabled={!canPlay}>
            100▶
          </button>
          <button type="button" className="player-btn" title="跳到结尾 (End)" onClick={jumpToEnd} disabled={!canPlay}>
            ▶|
          </button>
          <span className="quick-sep" />
          <button type="button" className="player-btn" title="停止并回到起点" onClick={stop} disabled={!hasStitches}>
            ■ 停止
          </button>
          <button type="button" className="player-btn" title="从头重播" onClick={replay} disabled={!canPlay}>
            <Icon name="refresh" size={14} /> 重播
          </button>
          <button type="button" className="player-btn" title="跳到当前颜色块起点" onClick={jumpToThreadStart} disabled={!canPlay || !currentBlock}>
            线程起点
          </button>
        </div>

        <div className="player-timeline">
          <div className="timeline-bar" aria-label="时间轴：颜色块与事件">
            {project.colorBlocks.map((block, index) => {
              const left = total > 0 ? (block.startStitch / total) * 100 : 0;
              const width = total > 0 ? ((block.endStitch - block.startStitch + 1) / total) * 100 : 0;
              return (
                <button
                  key={`${block.index}-${block.threadColorId}-${index}`}
                  type="button"
                  className="timeline-block"
                  style={{ left: `${left}%`, width: `${Math.max(0.3, width)}%`, background: blockHex(block.threadColorId) }}
                  title={`颜色块 ${block.index + 1} · ${blockName(block.threadColorId)} · 针 ${block.startStitch + 1}–${block.endStitch + 1}（点击跳到块首）`}
                  onClick={() => seek(block.startStitch + 1)}
                />
              );
            })}
            {range ? (
              <span
                className="timeline-range"
                style={{
                  left: `${total > 0 ? (range.start / total) * 100 : 0}%`,
                  width: `${total > 0 ? ((range.end - range.start) / total) * 100 : 0}%`,
                }}
                title={range.label}
              />
            ) : null}
            {timelineEvents.map((event, index) => (
              <button
                key={`${event.index}-${event.type}-${index}`}
                type="button"
                className={`timeline-marker ${EVENT_TONE[event.type]}`}
                style={{ left: `${total > 0 ? (event.index / Math.max(1, total)) * 100 : 0}%` }}
                title={`${event.label} @ 针 ${event.index + 1}`}
                onClick={() => seek(event.index + 1)}
              />
            ))}
            <span
              className="timeline-cursor"
              style={{ left: `${total > 0 ? (cursor / total) * 100 : 0}%` }}
            />
          </div>
          <input
            className="player-slider"
            type="range"
            min={0}
            max={Math.max(1, total)}
            step={1}
            value={Math.min(cursor, total)}
            onChange={(event) => seek(Number(event.target.value))}
            disabled={!canPlay}
            aria-label="针迹时间轴（按针数）"
          />
          <div className="player-time-row">
            <span>
              视觉 <strong>{formatClock(visualElapsed)}</strong> / {formatClock(visualTotal)}
              <span className="muted"> · 剩余 {formatClock(visualRemaining)}</span>
            </span>
            <span className="muted">
              真实刺绣估算：{formatDuration(realEstimateSeconds)}（估算值，非机器实测） · 1x 基准 {PLAYBACK_BASE_DURATION_MS / 1000}s/全设计
            </span>
          </div>
        </div>

        <div className="player-speed">
          <label className="field-label" htmlFor="player-speed">速度</label>
          <select
            id="player-speed"
            className="input select"
            value={speedMode}
            onChange={(event) => setSpeedMode(event.target.value as typeof speedMode)}
          >
            {SPEED_OPTIONS.map((value) => (
              <option key={value} value={String(value)}>{value}x</option>
            ))}
            <option value="custom">自定义</option>
          </select>
          {speedMode === 'custom' ? (
            <input
              className="input player-custom-speed"
              type="number"
              min={0.1}
              max={16}
              step={0.1}
              value={customSpeed}
              onChange={(event) => setCustomSpeed(event.target.value)}
              aria-label="自定义播放速度倍率"
            />
          ) : null}
          <Button
            size="sm"
            variant={infoOpen ? 'secondary' : 'ghost'}
            onClick={() => setInfoOpen((value) => !value)}
            title="展开或收起播放信息面板"
          >
            <Icon name="info" size={14} /> 播放信息 {infoOpen ? '▾' : '▸'}
          </Button>
        </div>
      </section>

      {infoOpen ? (
        <section className="player-info-panel">
          <div className="player-info-grid">
            <div className="player-info-item">
              <span>当前对象</span>
              <strong className="ellipsis">{currentDesignObject?.name ?? '—'}</strong>
              <small className="ellipsis">{currentSpan ? `${currentSpan.objectId} · 序列 #${(currentEmbroidery?.sequence ?? 0) + 1}` : '—'}</small>
            </div>
            <div className="player-info-item">
              <span>当前线程</span>
              <strong className="inline-flex">
                <span className="swatch-dot" style={{ background: blockHex(currentBlock?.threadColorId) }} />
                {blockName(currentBlock?.threadColorId)}
              </strong>
              <small>当前块累计 {formatNumber(currentBlockNormal)} / {formatNumber(currentBlockTotalNormal)} 针</small>
            </div>
            <div className="player-info-item">
              <span>下一线程</span>
              <strong className="inline-flex">
                <span className="swatch-dot" style={{ background: blockHex(nextBlock?.threadColorId) }} />
                {blockName(nextBlock?.threadColorId)}
              </strong>
              <small>{nextBlock ? `块 #${nextBlock.index + 1}` : '最后一色'}</small>
            </div>
            <div className="player-info-item">
              <span>颜色块</span>
              <strong>{currentBlock ? `#${currentBlock.index + 1} / ${project.colorBlocks.length}` : `0 / ${project.colorBlocks.length}`}</strong>
              <small>{currentBlock ? `针 ${currentBlock.startStitch + 1}–${currentBlock.endStitch + 1}` : '—'}</small>
            </div>
            <div className="player-info-item">
              <span>针迹序号</span>
              <strong>{formatNumber(cursor)} / {formatNumber(total)}</strong>
              <small>{currentStitch ? `针迹 #${cursor} · ${STITCH_KIND_LABEL[currentStitch.kind] ?? currentStitch.kind}` : '尚未执行针迹'}</small>
            </div>
            <div className="player-info-item">
              <span>当前坐标 / 针迹类型</span>
              <strong>{currentStitch ? `${currentStitch.x.toFixed(2)}, ${currentStitch.y.toFixed(2)} mm` : '—'}</strong>
              <small>前 {previousStitch ? `#${cursor - 1} ${STITCH_KIND_LABEL[previousStitch.kind] ?? previousStitch.kind}` : '—'} · 后 {nextStitch ? `#${cursor + 1} ${STITCH_KIND_LABEL[nextStitch.kind] ?? nextStitch.kind}` : '—'}</small>
            </div>
            <div className="player-info-item">
              <span>最近事件</span>
              <strong>{lastEvent ? lastEvent.label : '尚无事件'}</strong>
              <small>{lastEvent ? `针 #${lastEvent.index + 1}` : '—'}</small>
            </div>
            <div className="player-info-item">
              <span>视觉时间</span>
              <strong>{formatClock(visualElapsed)} / {formatClock(visualTotal)}</strong>
              <small>剩余 {formatClock(visualRemaining)} · 当前 {effectiveSpeed}x</small>
            </div>
          </div>

          <div className="player-info-lists">
            <div className="player-list-card">
              <header>
                <strong>颜色块（点击跳转 / 单独播放）</strong>
                <span className="muted small">{project.colorBlocks.length} 块</span>
              </header>
              <div className="player-block-list">
                {project.colorBlocks.map((block, index) => (
                  <div
                    key={`${block.index}-${block.threadColorId}-${index}`}
                    className={currentBlock && currentBlock.index === block.index ? 'player-block is-active' : 'player-block'}
                  >
                    <button type="button" className="player-block-main" onClick={() => seek(block.startStitch + 1)}>
                      <span className="swatch-dot" style={{ background: blockHex(block.threadColorId) }} />
                      <span>{blockName(block.threadColorId)}</span>
                      <small>#{block.index + 1} · {formatNumber(block.stitchCount)} 针</small>
                    </button>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => playRange(block.startStitch, block.endStitch + 1, `只播放颜色块：${blockName(block.threadColorId)}`)}
                      disabled={!canPlay}
                    >
                      只播此块
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="player-list-card">
              <header>
                <strong>{range ? '播放范围操作' : '定位与局部播放'}</strong>
                <span className="muted small">{range ? range.label : '全局'}</span>
              </header>
              <div className="player-action-grid">
                <Button size="sm" variant="secondary" onClick={playFromCurrentObject} disabled={!canPlay || !currentSpan}>
                  从当前对象开始播放
                </Button>
                <Button size="sm" variant="ghost" onClick={playOnlyCurrentObject} disabled={!canPlay || !currentSpan}>
                  只播放当前对象
                </Button>
                <Button size="sm" variant="ghost" onClick={playOnlyCurrentBlock} disabled={!canPlay || !currentBlock}>
                  只播放当前颜色块
                </Button>
                <Button size="sm" variant="ghost" onClick={clearRange} disabled={!range}>
                  清除播放范围
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (!currentSpan) return;
                    state.actions.selectObjects([currentSpan.objectId]);
                    state.actions.setView('editor');
                  }}
                  disabled={!currentSpan}
                  title="切到编辑器并选中当前针迹所属对象"
                >
                  在编辑器中定位当前对象
                </Button>
              </div>
              <p className="muted small">
                播放模式只读；退出后恢复编辑。只播放对象/颜色块会设置局部播放范围，范围仍按真实针迹索引推进。
              </p>
            </div>

            <div className="player-list-card player-event-card">
              <header>
                <strong>针迹事件</strong>
                <span className="muted small">{playbackIndex.events.length} 个事件（点击事件跳转）</span>
              </header>
              <div className="player-event-list">
                {eventList.map((event, index) => (
                  <button
                    key={`${event.index}-${event.type}-${index}`}
                    type="button"
                    className={`player-event ${EVENT_TONE[event.type]} ${Math.abs(event.index - currentIndex) <= 2 ? 'is-near' : ''}`}
                    onClick={() => seek(event.index + 1)}
                  >
                    <span>#{event.index + 1}</span>
                    <strong>{event.label}</strong>
                    <small>{event.objectId ? (project.design.objects.find((object) => object.id === event.objectId)?.name ?? event.objectId) : ''}</small>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {warnings.length > 0 ? (
        <div className="player-warning-strip">
          <Icon name="alert" size={14} />
          {warnings.slice(0, 2).join(' · ')}
          {warnings.length > 2 ? ` 等 ${warnings.length} 条` : ''}
        </div>
      ) : null}
      {run ? (
        <div className="player-run-strip">
          引擎 {run.engineId} {run.engineVersion} · 确定性指纹 {run.fingerprint.slice(0, 12)} · 质量分 {quality?.score ?? '—'}
        </div>
      ) : null}
    </div>
  );
}
