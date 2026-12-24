import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onResume } from '../src/client/resume';

describe('resume scheduler', () => {
  let page: EventTarget & { hidden: boolean };
  let connection: { onLine: boolean };
  let window: EventTarget;
  const stops: (() => void)[] = [];
  const register = (every?: number) => {
    const run = vi.fn();
    stops.push(onResume(run, every));
    return run;
  };
  // Lets timers and the promise that starts each task settle.
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    window = new EventTarget();
    page = Object.assign(new EventTarget(), { hidden: false });
    connection = { onLine: true };
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', page);
    vi.stubGlobal('navigator', connection);
  });
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('runs every task once for a burst of resume signals', async () => {
    const sync = register(5_000);
    const update = register();
    window.dispatchEvent(new Event('focus'));
    page.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    await advance(100);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await advance(100);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('polls each task at its own interval, only while visible and online', async () => {
    const fast = register(5_000);
    const slow = register(30_000);
    const eventsOnly = register();
    await advance(30_000);
    expect(fast).toHaveBeenCalledTimes(6);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(eventsOnly).not.toHaveBeenCalled();
    page.hidden = true;
    await advance(30_000);
    connection.onLine = false;
    page.hidden = false;
    await advance(30_000);
    expect(fast).toHaveBeenCalledTimes(6);
    // A resume signal while offline waits for the "online" event.
    window.dispatchEvent(new Event('focus'));
    await advance(100);
    expect(fast).toHaveBeenCalledTimes(6);
  });

  it('counts the interval from the last start, so a resume postpones the next poll', async () => {
    const task = register(5_000);
    await advance(4_000);
    window.dispatchEvent(new Event('focus'));
    await advance(100);
    expect(task).toHaveBeenCalledTimes(1);
    // Without the resume, the poll would have run at 5 s.
    await advance(3_000);
    expect(task).toHaveBeenCalledTimes(1);
    // Polls are checked once a second, so the next one follows within a second of being due.
    await advance(3_000);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('isolates failing tasks and stops listening once every task is unregistered', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('Server unavailable')));
    stops.push(onResume(failing, 5_000));
    const healthy = register(5_000);
    await advance(5_000);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
    for (const stop of stops.splice(0)) stop();
    window.dispatchEvent(new Event('online'));
    await advance(10_000);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
