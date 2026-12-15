import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MACHINE_SIM_SPEEDS,
  buildMachinePlan,
  createMachineState,
  machineMarkStale,
  machinePause,
  machineRethread,
  machineSetSpeed,
  machineStart,
  machineStop,
  machineTick,
  machineTriggerThreadBreak,
  type MachineLogEntry,
  type MachineSimState,
  type MachineStatus,
} from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { StitchCanvas } from '../components/StitchCanvas';
import { Badge, Button, EmptyState } from '../components/Controls';
import { Icon } from '../components/Icons';
import { formatNumber, threadHex } from '../lib/format';

const MACHINE_STATUS_LABEL: Record<MachineStatus, string> = {
  idle: '待机',
  running: '运行中',
  paused: '已暂停（软件内）',
  completed: '已完成',
  error: '异常停止',
};

const MACHINE_STATUS_TONE: Record<MachineStatus, 'ok' | 'warn' | 'fail' | 'info' | 'neutral'> = {
  idle: 'neutral',
  running: 'ok',
  paused: 'warn',
  completed: 'info',
  error: 'fail',
};

function formatMachineTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} 分 ${seconds} 秒`;
}

function logText(
  entry: MachineLogEntry,
  threadName: (id?: string) => string,
  objectName: (id?: string) => string,
): string {
  switch (entry.kind) {
    case 'start':
      return entry.message ?? '机器启动';
    case 'pause':
      return '暂停（软件内）';
    case 'resume':
      return '继续执行';
    case 'complete':
      return entry.message ?? '执行完成';
    case 'thread-change':
      return `换线 → ${threadName(entry.threadColorId)}`;
    case 'trim':
      return '剪线';
    case 'stop':
      return '停机';
    case 'object-start':
      return `进入对象：${objectName(entry.objectId)}`;
    case 'thread-break':
      return '线程断线';
    case 'rethread':
      return entry.message ?? '重新穿线';
    case 'alarm':
      return entry.message ?? '异常告警';
    case 'reset':
      return '停止并复位';
    default:
      return entry.kind;
  }
}

export function MachineSimView(): JSX.Element {
  const state = useWorkspace();
  const { project, busy, stitchStale } = state;
  const stitches = project.stitches;
  const total = stitches.length;
  const hasStitches = total > 0;
  const stale = Boolean(stitchStale);
  const canRun = hasStitches && !stale && busy !== 'digitize';
  const plan = useMemo(() => buildMachinePlan(stitches, project.colorBlocks), [project.colorBlocks, stitches]);
  const [machine, setMachine] = useState<MachineSimState>(() => createMachineState(16));
  const machineRef = useRef(machine);
  const planRef = useRef(plan);

  // Keep action transitions and the RAF loop using the exact same latest state.
  const apply = (updater: (current: MachineSimState) => MachineSimState): void => {
    const next = updater(machineRef.current);
    machineRef.current = next;
    setMachine(next);
  };

  // A new stitch plan resets the simulator to idle with the previous speed kept.
  useEffect(() => {
    if (planRef.current === plan) return;
    planRef.current = plan;
    const fresh = createMachineState(machineRef.current.speed);
    machineRef.current = fresh;
    setMachine(fresh);
  }, [plan]);

  // A stale plan must not keep the machine running; surface an explicit alarm.
  useEffect(() => {
    if (!stale) return;
    const current = machineRef.current;
    if (current.status !== 'running' && current.status !== 'paused') return;
    const next = machineMarkStale(planRef.current, current);
    machineRef.current = next;
    setMachine(next);
  }, [stale]);

  // Simulation clock: running advances simulated machine time by real time × speed.
  useEffect(() => {
    if (machine.status !== 'running' || !canRun) return undefined;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number): void => {
      const current = machineRef.current;
      if (current.status !== 'running') return;
      const delta = now - last;
      last = now;
      const next = machineTick(planRef.current, current, delta);
      if (next !== current) {
        machineRef.current = next;
        setMachine(next);
      }
      if (next.status === 'running') frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [canRun, machine.status, plan]);

  const palette = project.embroidery.threadPalette;
  const threadName = (id?: string): string => (id ? palette.find((thread) => thread.id === id)?.name ?? id : '—');
  const threadHexValue = (id?: string): string => (id ? threadHex(palette, id) : '#8b98a8');
  const objectName = (id?: string): string => (id ? project.design.objects.find((object) => object.id === id)?.name ?? id : '—');

  const currentStitch = machine.cursor > 0 ? stitches[Math.min(total - 1, machine.cursor - 1)] ?? null : null;
  const currentThreadId = machine.currentThreadId;
  const currentObjectId = currentStitch?.sourceObjectId ?? machine.lastObjectId ?? undefined;
  const progressPercent = plan.totalMs > 0
    ? Math.max(0, Math.min(100, (machine.simulatedMs / plan.totalMs) * 100))
    : machine.cursor >= total && total > 0 ? 100 : 0;
  const latestLog = machine.log[machine.log.length - 1] ?? null;
  const visibleLog = machine.log.slice(-300).reverse();

  const startPause = (): void => {
    if (!canRun) return;
    apply((current) =>
      current.status === 'running' ? machinePause(current) : machineStart(plan, current),
    );
  };

  const stopReset = (): void => apply((current) => machineStop(current));

  const triggerBreak = (): void => {
    if (!canRun) return;
    apply((current) => machineTriggerThreadBreak(plan, current));
  };

  const rethread = (resume: boolean): void => apply((current) => machineRethread(current, resume));

  const setSpeed = (value: number): void => apply((current) => machineSetSpeed(current, value));

  const startLabel =
    machine.status === 'running'
      ? '暂停（软件内）'
      : machine.status === 'paused'
        ? '继续'
        : machine.status === 'completed'
          ? '再次运行'
          : '启动';
  const startDisabled = !canRun || machine.status === 'error';

  if (!hasStitches) {
    return (
      <div className="player-shell player-shell--empty">
        <EmptyState
          title="还没有可模拟的针迹计划"
          description="先在制版/编辑页生成并同步针迹，再进入机器模拟。"
          action={
            <Button variant="gold" onClick={() => state.actions.setView('digitize')}>
              <Icon name="needle" /> 去制版
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="machine-shell">
      <header className="player-toolbar machine-toolbar">
        <div className="button-row">
          <span className="machine-title">
            <Icon name="machine" size={18} /> Machine Simulation
          </span>
          <Badge tone="info">软件内模拟 · 非真实设备</Badge>
          <span className="muted small">独立于 Stitch Player 的机器执行状态机</span>
        </div>
        <div className="button-row">
          <Badge tone={stale ? 'warn' : 'ok'}>{stale ? '针迹计划已过期' : '针迹计划已同步'}</Badge>
          <label className="field-label" htmlFor="machine-speed">仿真速度</label>
          <select
            id="machine-speed"
            className="input select machine-speed-select"
            value={machine.speed}
            onChange={(event) => setSpeed(Number(event.target.value))}
          >
            {MACHINE_SIM_SPEEDS.map((value) => (
              <option key={value} value={value}>{value}x</option>
            ))}
          </select>
          <span className="muted small">1x = 估算真实节奏</span>
        </div>
      </header>

      <div className="machine-body">
        <section className="machine-stage-card">
          <div className="machine-stage">
            <StitchCanvas
              project={project}
              progress={total > 0 ? machine.cursor / total : 0}
              showJumps
              showUnderlay
            />
            <div className="machine-stage-badge">
              <span className={`dot ${machine.status === 'running' ? 'dot--ok' : machine.status === 'error' ? 'dot--error' : 'dot--idle'}`} />
              {MACHINE_STATUS_LABEL[machine.status]}
              <span className="muted">· 针 {formatNumber(machine.cursor)} / {formatNumber(total)}</span>
            </div>
            {stale ? (
              <div className="player-blocker">
                <div className="player-blocker-card">
                  <Icon name="alert" size={26} />
                  <h3>{busy === 'digitize' ? '正在重新制版…' : '针迹计划已过期，机器模拟已锁定'}</h3>
                  <p>
                    机内执行只能消费与当前文档一致的针迹计划；请重新制版后再启动。正在运行的模拟会被立即暂停并进入异常状态。
                  </p>
                  <Button variant="gold" onClick={() => void state.actions.digitize()} disabled={busy !== null}>
                    <Icon name="needle" /> {busy === 'digitize' ? '制版中…' : '重新制版'}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="machine-progress-footer">
            <div className="machine-progress-track">
              <span className="machine-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
            <div className="machine-progress-meta">
              <span>
                仿真时间 <strong>{formatMachineTime(machine.simulatedMs)}</strong> / {formatMachineTime(plan.totalMs)}
                <span className="muted"> · {progressPercent.toFixed(1)}%</span>
              </span>
              <span className="muted">
                {latestLog ? `最近：${logText(latestLog, threadName, objectName)}` : '尚无机器事件'}
                {machine.speed > 1 ? ` · 当前 ${machine.speed}x` : ''}
              </span>
            </div>
          </div>
        </section>

        <aside className="machine-console">
          <div className="machine-console-card">
            <header className="machine-console-head">
              <strong>机器状态</strong>
              <Badge tone={MACHINE_STATUS_TONE[machine.status]}>{MACHINE_STATUS_LABEL[machine.status]}</Badge>
            </header>
            <div className="machine-kv-grid">
              <div className="kv"><span>当前线程</span><strong className="inline-flex"><span className="swatch-dot" style={{ background: threadHexValue(currentThreadId ?? undefined) }} />{threadName(currentThreadId ?? undefined)}</strong></div>
              <div className="kv"><span>颜色块</span><strong>{machine.colorBlockIndex >= 0 ? `#${machine.colorBlockIndex + 1} / ${plan.colorBlocks.length}` : `— / ${plan.colorBlocks.length}`}</strong></div>
              <div className="kv"><span>针迹序号</span><strong>{formatNumber(machine.cursor)} / {formatNumber(total)}</strong></div>
              <div className="kv"><span>当前对象</span><strong className="ellipsis">{objectName(currentObjectId)}</strong></div>
              <div className="kv"><span>当前坐标</span><strong>{currentStitch ? `${currentStitch.x.toFixed(2)}, ${currentStitch.y.toFixed(2)} mm` : '—'}</strong></div>
              <div className="kv"><span>最近事件</span><strong>{latestLog ? logText(latestLog, threadName, objectName) : '—'}</strong></div>
            </div>
          </div>

          {machine.alarm ? (
            <div className={`machine-alarm machine-alarm--${machine.alarm.type}`}>
              <header>
                <Icon name="alert" size={15} />
                <strong>{machine.alarm.type === 'thread-break' ? '线程断线' : '针迹计划过期'}</strong>
                <span>针 #{machine.alarm.stitchIndex + 1}</span>
              </header>
              <p>{machine.alarm.message}</p>
              {machine.alarm.threadColorId ? (
                <small>相关线程：{threadName(machine.alarm.threadColorId)}</small>
              ) : null}
              {machine.alarm.type === 'thread-break' ? (
                <div className="button-row">
                  <Button variant="gold" onClick={() => rethread(false)}>
                    <Icon name="refresh" /> 重新穿线（暂停）
                  </Button>
                  <Button variant="secondary" onClick={() => rethread(true)}>
                    重新穿线并继续
                  </Button>
                </div>
              ) : (
                <div className="button-row">
                  <Button variant="gold" onClick={() => void state.actions.digitize()} disabled={busy !== null}>
                    <Icon name="needle" /> {busy === 'digitize' ? '制版中…' : '重新制版'}
                  </Button>
                </div>
              )}
            </div>
          ) : null}

          <div className="machine-console-card">
            <header className="machine-console-head"><strong>执行控制</strong></header>
            <div className="button-row">
              <Button variant="gold" onClick={startPause} disabled={startDisabled}>
                <Icon name={machine.status === 'running' ? 'minus' : 'play'} /> {startLabel}
              </Button>
              <Button
                variant="ghost"
                onClick={stopReset}
                disabled={machine.status === 'idle' && machine.simulatedMs === 0}
              >
                <Icon name="stop" /> 停止并复位
              </Button>
            </div>
            <p className="muted small">
              软件内暂停只冻结当前模拟，不代表真实设备暂停或急停。停止并复位会清空当前执行进度和日志。
            </p>
          </div>

          <div className="machine-console-card machine-exception-card">
            <header className="machine-console-head"><strong>异常注入（仅模拟）</strong></header>
            <p className="muted small">在运行或软件内暂停时注入一次线程断线，机器立即进入异常停止；重新穿线后可选择暂停等待或继续执行。</p>
            <Button
              variant="danger"
              onClick={triggerBreak}
              disabled={
                !canRun ||
                (machine.status !== 'running' && machine.status !== 'paused') ||
                !currentThreadId
              }
            >
              <Icon name="alert" /> 模拟线程断线
            </Button>
          </div>

          <div className="machine-console-card machine-rhythm-card">
            <header className="machine-console-head"><strong>仿真节奏</strong></header>
            <p className="muted small">
              1x：普通针约 14 针/秒，剪线 0.4 秒，换色 3 秒，停机 2 秒，跳针按 40 mm/s；速度倍率只缩放仿真时钟。
            </p>
            <p className="muted small">
              机器模拟与 Stitch Player 相互独立：本页不会修改针迹计划或编辑状态。
            </p>
          </div>
        </aside>
      </div>

      <section className="machine-log-card">
        <header className="machine-log-head">
          <strong>机器事件日志</strong>
          <span className="muted small">显示最近 {visibleLog.length} / {machine.log.length} 条 · 最近事件在最上方</span>
        </header>
        <div className="machine-log-list">
          {visibleLog.length === 0 ? (
            <p className="muted small">启动机器后，换线、剪线、停机、对象切换与异常事件会记录在这里。</p>
          ) : (
            visibleLog.map((entry) => (
              <div key={entry.seq} className={`machine-log-row machine-log-${entry.kind}`}>
                <span className="machine-log-time">{formatMachineTime(entry.simulatedMs)}</span>
                <span className="machine-log-seq">#{entry.seq}</span>
                <strong>{logText(entry, threadName, objectName)}</strong>
                <span className="machine-log-meta">
                  针 #{entry.stitchIndex + 1}
                  {entry.threadColorId ? ` · ${threadName(entry.threadColorId)}` : ''}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
