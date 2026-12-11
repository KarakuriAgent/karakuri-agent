/**
 * 定時要約のタイマー。SESSION_SUMMARY_HOUR:MINUTE からの時間幅の間、一定間隔で最近使われた
 * セッションを確認し、要約が必要なら 1 回要約する。ターンの到着を待たないので、bot が就寝中で
 * 通知が来ない時間帯でも定刻に要約され、起床後の最初のターンが要約待ちで遅れない。
 *
 * 要約はそのセッションのスレッド mutex を取ってから行い、通常のターンと同時に履歴を書き換えない。
 */

import { createLogger } from '../utils/logger.js';

const logger = createLogger('ScheduledSummaryRunner');
const MINUTE_MS = 60_000;

export interface ScheduledSummaryAgent {
  getScheduledSummaryCandidates(): string[];
  runScheduledSummary(sessionId: string, now?: Date): Promise<boolean>;
}

export interface ScheduledSummaryRunnerOptions {
  agent: ScheduledSummaryAgent;
  runExclusive: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>;
  checkIntervalMinutes?: number | undefined;
  now?: () => Date;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export class ScheduledSummaryRunner {
  private readonly now: () => Date;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly checkIntervalMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private closed = false;
  private started = false;

  constructor(private readonly options: ScheduledSummaryRunnerOptions) {
    this.now = options.now ?? (() => new Date());
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
    this.checkIntervalMs = Math.max(1, options.checkIntervalMinutes ?? 5) * MINUTE_MS;
  }

  start(): void {
    if (this.closed || this.started) {
      return;
    }
    this.started = true;
    this.scheduleNext();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer != null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    await this.inFlight;
  }

  /** 候補セッションを順に（並列にせず）確認・要約する。要約したセッション数を返す */
  async tickOnce(): Promise<number> {
    let summarized = 0;
    for (const sessionId of this.options.agent.getScheduledSummaryCandidates()) {
      if (this.closed) {
        break;
      }
      try {
        const done = await this.options.runExclusive(
          sessionId,
          () => this.options.agent.runScheduledSummary(sessionId, this.now()),
        );
        if (done) {
          summarized += 1;
        }
      } catch (error) {
        // 失敗しても時間幅内の次の tick で再試行される（summarizedAt が更新されないため）
        logger.error('Scheduled session summarization failed', error, { sessionId });
      }
    }
    return summarized;
  }

  private scheduleNext(): void {
    if (this.closed) {
      return;
    }
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      this.inFlight = this.tickOnce()
        .then(() => undefined, (error: unknown) => {
          logger.error('Scheduled summary tick failed', error);
        })
        .finally(() => {
          this.inFlight = null;
          this.scheduleNext();
        });
    }, this.checkIntervalMs);
    this.timer.unref?.();
  }
}
