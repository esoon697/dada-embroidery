import type { DigitizeJobCoordinator } from './DigitizeJobCoordinator';

export type LifecycleTask = 'new' | 'open' | 'close' | 'exit' | 'recover' | 'restore';

/**
 * Serializes project lifecycle operations (new/open/close/exit) and cancels +
 * settles any in-flight engine job before a project switch touches state.
 */
export class ProjectLifecycleService {
  private queue: Promise<unknown> = Promise.resolve();
  private locked = false;
  private pending = 0;
  private currentTask: LifecycleTask | null = null;

  constructor(private readonly coordinator?: DigitizeJobCoordinator) {}

  get isLocked(): boolean {
    return this.locked;
  }

  get activeTask(): LifecycleTask | null {
    return this.currentTask;
  }

  get pendingCount(): number {
    return this.pending;
  }

  async runExclusive<T>(
    task: LifecycleTask,
    action: () => Promise<T>,
    options: { cancelActiveJob?: boolean } = {},
  ): Promise<T> {
    this.pending += 1;
    const run = async (): Promise<T> => {
      this.locked = true;
      this.currentTask = task;
      try {
        if (options.cancelActiveJob !== false) {
          this.coordinator?.cancelActive('lifecycle');
          await this.coordinator?.waitForIdle();
        }
        return await action();
      } finally {
        this.locked = false;
        this.currentTask = null;
        this.pending -= 1;
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
