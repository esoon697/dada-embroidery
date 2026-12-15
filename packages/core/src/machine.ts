import type { ColorBlock, Stitch } from './stitch.js';
import { findColorBlockAt } from './playback.js';

export type MachineStatus = 'idle' | 'running' | 'paused' | 'completed' | 'error';
export type MachineAlarmType = 'thread-break' | 'plan-stale';

export type MachineAlarm = {
  type: MachineAlarmType;
  message: string;
  stitchIndex: number;
  threadColorId?: string;
  simulatedMs: number;
};

export type MachineLogKind =
  | 'start'
  | 'pause'
  | 'resume'
  | 'complete'
  | 'thread-change'
  | 'trim'
  | 'stop'
  | 'object-start'
  | 'thread-break'
  | 'rethread'
  | 'alarm'
  | 'reset';

export type MachineLogEntry = {
  seq: number;
  kind: MachineLogKind;
  stitchIndex: number;
  simulatedMs: number;
  threadColorId?: string;
  objectId?: string;
  message?: string;
};

export type MachinePlan = {
  stitches: readonly Stitch[];
  colorBlocks: readonly ColorBlock[];
  /** Simulated duration of each stitch at 1x machine speed (ms). */
  durationsMs: number[];
  /** cumulativeMs[k] = time after executing stitches[0..k-1]. */
  cumulativeMs: number[];
  totalMs: number;
};

export type MachineSimState = {
  status: MachineStatus;
  /** Number of stitches executed by the simulated machine (0..total). */
  cursor: number;
  /** Simulation speed multiplier; 1x is the estimated real machine rhythm. */
  speed: number;
  simulatedMs: number;
  currentThreadId: string | null;
  colorBlockIndex: number;
  lastObjectId: string | null;
  alarm: MachineAlarm | null;
  log: MachineLogEntry[];
  logSeq: number;
};

export const MACHINE_SIM_SPEEDS = [1, 4, 16, 64, 256] as const;
const MACHINE_LOG_LIMIT = 600;

/**
 * Build the machine simulator's timing model. This model is intentionally
 * separate from the Stitch Player's visual clock: it estimates machine time
 * (normal stitches at 14/s, jumps by distance at 40mm/s, trim 0.4s,
 * thread change 3s, stop 2s) so the simulator can show color-change, trim,
 * stop and fault behavior at a plausible rhythm.
 */
export function buildMachinePlan(stitches: readonly Stitch[], colorBlocks: readonly ColorBlock[]): MachinePlan {
  const durationsMs = new Array<number>(stitches.length);
  const cumulativeMs = new Array<number>(stitches.length + 1).fill(0);
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    let duration = 0;
    if (stitch.kind === 'normal') {
      duration = 1000 / 14;
    } else if (stitch.kind === 'jump') {
      const previous = i > 0 ? stitches[i - 1]! : { x: 0, y: 0 };
      duration = Math.max(10, (Math.hypot(stitch.x - previous.x, stitch.y - previous.y) / 40) * 1000);
    } else if (stitch.kind === 'trim') {
      duration = 400;
    } else if (stitch.kind === 'color-change') {
      duration = 3000;
    } else if (stitch.kind === 'stop') {
      duration = 2000;
    }
    durationsMs[i] = duration;
    cumulativeMs[i + 1] = cumulativeMs[i]! + duration;
  }
  return {
    stitches,
    colorBlocks,
    durationsMs,
    cumulativeMs,
    totalMs: cumulativeMs[stitches.length] ?? 0,
  };
}

export function createMachineState(speed = 1): MachineSimState {
  return {
    status: 'idle',
    cursor: 0,
    speed: Math.min(256, Math.max(1, speed)),
    simulatedMs: 0,
    currentThreadId: null,
    colorBlockIndex: -1,
    lastObjectId: null,
    alarm: null,
    log: [],
    logSeq: 0,
  };
}

/** Number of executed stitches at a simulated time (binary search). */
export function machineCursorAt(plan: MachinePlan, simulatedMs: number): number {
  const time = Math.max(0, Math.min(plan.totalMs, simulatedMs));
  let low = 0;
  let high = plan.cumulativeMs.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((plan.cumulativeMs[mid] ?? 0) <= time) low = mid;
    else high = mid - 1;
  }
  return Math.min(plan.stitches.length, low);
}

function firstThreadId(plan: MachinePlan): string | null {
  return plan.colorBlocks[0]?.threadColorId ?? null;
}

function appendLog(
  state: MachineSimState,
  entries: Array<Omit<MachineLogEntry, 'seq'>>,
): MachineSimState {
  if (entries.length === 0) return state;
  let seq = state.logSeq;
  const log = [...state.log];
  for (const entry of entries) {
    seq += 1;
    log.push({ seq, ...entry });
  }
  while (log.length > MACHINE_LOG_LIMIT) log.shift();
  return { ...state, log, logSeq: seq };
}

function withLog(state: MachineSimState, entry: Omit<MachineLogEntry, 'seq'>): MachineSimState {
  return appendLog(state, [entry]);
}

function logTime(plan: MachinePlan, index: number): number {
  return plan.cumulativeMs[Math.max(0, Math.min(plan.stitches.length, index + 1))] ?? 0;
}

export function machineSetSpeed(state: MachineSimState, speed: number): MachineSimState {
  return { ...state, speed: Math.min(256, Math.max(1, Number.isFinite(speed) ? speed : 1)) };
}

/**
 * Start, resume, or restart the simulated machine.
 * - paused → resume from the same cursor (resume log)
 * - idle/completed → fresh run from stitch 0
 * - error → ignored (the alarm must be handled first)
 */
export function machineStart(plan: MachinePlan, state: MachineSimState): MachineSimState {
  if (state.status === 'error') return state;
  if (state.status === 'running') return state;
  if (state.status === 'paused') {
    return withLog(
      { ...state, status: 'running', alarm: null },
      {
        kind: 'resume',
        stitchIndex: Math.max(0, state.cursor - 1),
        simulatedMs: state.simulatedMs,
        threadColorId: state.currentThreadId ?? undefined,
      },
    );
  }
  const fresh = createMachineState(state.speed);
  const thread = firstThreadId(plan);
  return appendLog(
    {
      ...fresh,
      status: 'running',
      currentThreadId: thread,
      colorBlockIndex: plan.colorBlocks[0]?.index ?? -1,
    },
    [
      {
        kind: 'start',
        stitchIndex: 0,
        simulatedMs: 0,
        threadColorId: thread ?? undefined,
        message: `机器启动 · ${plan.stitches.length} 针`,
      },
    ],
  );
}

export function machinePause(state: MachineSimState): MachineSimState {
  if (state.status !== 'running') return state;
  return withLog(
    { ...state, status: 'paused' },
    {
      kind: 'pause',
      stitchIndex: Math.max(0, state.cursor - 1),
      simulatedMs: state.simulatedMs,
      threadColorId: state.currentThreadId ?? undefined,
    },
  );
}

/** Stop and reset to idle (cursor 0); the next start begins a fresh run. */
export function machineStop(state: MachineSimState): MachineSimState {
  const reset = createMachineState(state.speed);
  return appendLog(reset, [{ kind: 'reset', stitchIndex: 0, simulatedMs: 0, message: '停止并复位' }]);
}

/** Simulate a thread break: machine enters error and stops advancing. */
export function machineTriggerThreadBreak(plan: MachinePlan, state: MachineSimState): MachineSimState {
  if (state.status !== 'running' && state.status !== 'paused') return state;
  const thread = state.currentThreadId ?? firstThreadId(plan);
  if (!thread) return state;
  const alarm: MachineAlarm = {
    type: 'thread-break',
    message: '线程断线：机器停止执行，需要重新穿线后恢复。',
    stitchIndex: Math.max(0, state.cursor - 1),
    threadColorId: thread,
    simulatedMs: state.simulatedMs,
  };
  return withLog(
    { ...state, status: 'error', alarm },
    {
      kind: 'thread-break',
      stitchIndex: alarm.stitchIndex,
      simulatedMs: state.simulatedMs,
      threadColorId: thread,
      message: alarm.message,
    },
  );
}

/** Clear a thread-break alarm; resume=false leaves the machine paused. */
export function machineRethread(state: MachineSimState, resume: boolean): MachineSimState {
  if (state.status !== 'error' || state.alarm?.type !== 'thread-break') return state;
  return withLog(
    { ...state, status: resume ? 'running' : 'paused', alarm: null },
    {
      kind: 'rethread',
      stitchIndex: Math.max(0, state.cursor - 1),
      simulatedMs: state.simulatedMs,
      threadColorId: state.alarm.threadColorId,
      message: resume ? '重新穿线并继续执行' : '重新穿线完成，等待继续',
    },
  );
}

/** Mark a running/paused job as blocked because the stitch plan became stale. */
export function machineMarkStale(plan: MachinePlan, state: MachineSimState): MachineSimState {
  if (state.status !== 'running' && state.status !== 'paused') return state;
  const alarm: MachineAlarm = {
    type: 'plan-stale',
    message: '针迹计划已过期：机器已停止执行，请重新制版后再启动。',
    stitchIndex: Math.max(0, state.cursor - 1),
    simulatedMs: state.simulatedMs,
  };
  return withLog(
    { ...state, status: 'error', alarm },
    {
      kind: 'alarm',
      stitchIndex: alarm.stitchIndex,
      simulatedMs: state.simulatedMs,
      message: alarm.message,
    },
  );
}

/**
 * Advance the running machine by a slice of real time. Simulated time advances
 * by deltaRealMs × speed. Every stitch up to the new cursor is applied once,
 * logging machine-relevant events in stitch order.
 */
export function machineTick(plan: MachinePlan, state: MachineSimState, deltaRealMs: number): MachineSimState {
  if (state.status !== 'running') return state;
  if (plan.stitches.length === 0) {
    return appendLog(
      { ...state, status: 'completed', cursor: 0, simulatedMs: 0 },
      [{ kind: 'complete', stitchIndex: 0, simulatedMs: 0, message: '空计划完成' }],
    );
  }
  const delta = Math.max(0, Number.isFinite(deltaRealMs) ? deltaRealMs : 0) * state.speed;
  const targetMs = Math.min(plan.totalMs, state.simulatedMs + delta);
  const newCursor = machineCursorAt(plan, targetMs);
  const reachedEnd = targetMs >= plan.totalMs;
  if (newCursor === state.cursor && !reachedEnd) {
    return { ...state, simulatedMs: targetMs };
  }

  let thread = state.currentThreadId ?? firstThreadId(plan);
  let lastObject = state.lastObjectId;
  const entries: Array<Omit<MachineLogEntry, 'seq'>> = [];
  const total = plan.stitches.length;
  for (let i = state.cursor; i < newCursor; i += 1) {
    const stitch = plan.stitches[i]!;
    const time = logTime(plan, i);
    if (stitch.sourceObjectId && stitch.sourceObjectId !== lastObject) {
      lastObject = stitch.sourceObjectId;
      entries.push({
        kind: 'object-start',
        stitchIndex: i,
        simulatedMs: time,
        objectId: lastObject,
        threadColorId: thread ?? undefined,
      });
    }
    if (stitch.kind === 'color-change') {
      const block = findColorBlockAt(Math.min(total - 1, i + 1), plan.colorBlocks);
      const nextThread = block?.threadColorId ?? thread;
      thread = nextThread;
      entries.push({
        kind: 'thread-change',
        stitchIndex: i,
        simulatedMs: time,
        threadColorId: thread ?? undefined,
      });
    } else if (stitch.kind === 'trim') {
      entries.push({
        kind: 'trim',
        stitchIndex: i,
        simulatedMs: time,
        threadColorId: thread ?? undefined,
      });
    } else if (stitch.kind === 'stop') {
      entries.push({
        kind: 'stop',
        stitchIndex: i,
        simulatedMs: time,
        threadColorId: thread ?? undefined,
      });
    }
  }

  if (reachedEnd) {
    entries.push({
      kind: 'complete',
      stitchIndex: Math.max(0, total - 1),
      simulatedMs: plan.totalMs,
      threadColorId: thread ?? undefined,
      message: '机器执行完成',
    });
  }

  const block = findColorBlockAt(newCursor > 0 ? newCursor - 1 : 0, plan.colorBlocks);
  const next: MachineSimState = {
    ...state,
    cursor: newCursor,
    simulatedMs: targetMs,
    currentThreadId: thread ?? block?.threadColorId ?? state.currentThreadId,
    colorBlockIndex: block?.index ?? state.colorBlockIndex,
    lastObjectId: lastObject,
    status: reachedEnd ? 'completed' : 'running',
    log: state.log,
    logSeq: state.logSeq,
  };
  return appendLog(next, entries);
}

/** Convert a machine plan's simulated progress into a 0..1 fraction. */
export function machineProgress(plan: MachinePlan, state: MachineSimState): number {
  if (plan.totalMs <= 0) return plan.stitches.length > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, state.simulatedMs / plan.totalMs));
}
