import { describe, expect, it, vi } from 'vitest';

import { ScheduledSummaryRunner } from '../src/agent/scheduled-summary-runner.js';
import { KeyedMutex } from '../src/utils/mutex.js';

describe('ScheduledSummaryRunner', () => {
  it('summarizes candidates one at a time under the per-session mutex and survives failures', async () => {
    const order: string[] = [];
    const agent = {
      getScheduledSummaryCandidates: () => ['a', 'b', 'c'],
      runScheduledSummary: vi.fn(async (sessionId: string) => {
        order.push(`start:${sessionId}`);
        await Promise.resolve();
        order.push(`end:${sessionId}`);
        if (sessionId === 'b') {
          throw new Error('boom');
        }
        return sessionId === 'a';
      }),
    };
    const mutex = new KeyedMutex();
    const lockedSessions: string[] = [];
    const runExclusive = <T>(sessionId: string, task: () => Promise<T>): Promise<T> => {
      lockedSessions.push(sessionId);
      return mutex.runExclusive(sessionId, task);
    };
    const runner = new ScheduledSummaryRunner({ agent, runExclusive, now: () => new Date('2026-03-27T19:00:00Z') });

    await expect(runner.tickOnce()).resolves.toBe(1);
    expect(order).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
    expect(lockedSessions).toEqual(['a', 'b', 'c']);
  });

  it('waits for an in-flight turn on the same session before summarizing', async () => {
    const events: string[] = [];
    const mutex = new KeyedMutex();
    let releaseTurn!: () => void;
    const turn = mutex.runExclusive('a', () => new Promise<void>((resolve) => {
      events.push('turn:start');
      releaseTurn = () => {
        events.push('turn:end');
        resolve();
      };
    }));
    const agent = {
      getScheduledSummaryCandidates: () => ['a'],
      runScheduledSummary: vi.fn(async () => {
        events.push('summary');
        return true;
      }),
    };
    const runner = new ScheduledSummaryRunner({ agent, runExclusive: (id, task) => mutex.runExclusive(id, task) });

    const tick = runner.tickOnce();
    await Promise.resolve();
    expect(events).toEqual(['turn:start']);
    releaseTurn();
    await turn;
    await tick;
    expect(events).toEqual(['turn:start', 'turn:end', 'summary']);
  });

  it('ticks on its interval until closed', async () => {
    vi.useFakeTimers();
    try {
      const agent = {
        getScheduledSummaryCandidates: vi.fn(() => []),
        runScheduledSummary: vi.fn(async () => false),
      };
      const runner = new ScheduledSummaryRunner({ agent, runExclusive: (_id, task) => task(), checkIntervalMinutes: 5 });
      runner.start();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(agent.getScheduledSummaryCandidates).toHaveBeenCalledTimes(2);
      await runner.close();
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(agent.getScheduledSummaryCandidates).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
