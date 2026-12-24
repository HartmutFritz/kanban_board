import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../src/server/database';
import { EventHub } from '../src/server/events';

class FakeClient extends EventEmitter {
  release = vi.fn();
  constructor(readonly query: (text: string) => Promise<unknown>) {
    super();
  }
}

function hubFor(connect: () => Promise<FakeClient>) {
  const db = { $client: { connect } } as unknown as Database;
  return new EventHub(db, async () => true, { warn: () => {} });
}

describe('push notification listener', () => {
  afterEach(() => vi.useRealTimers());

  it('gives its connection back when listening fails, then retries', async () => {
    vi.useFakeTimers();
    const broken = new FakeClient(() => Promise.reject(new Error('refused')));
    const working = new FakeClient(() => Promise.resolve());
    const clients = [broken, working];
    const hub = hubFor(async () => clients.shift()!);
    await hub.start();
    expect(broken.release).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(0);
    expect(working.release).not.toHaveBeenCalled();
    await hub.close();
    expect(working.release).toHaveBeenCalledOnce();
  });

  it('gives its connection back when the server stops while connecting', async () => {
    let connected: (client: FakeClient) => void = () => {};
    const hub = hubFor(() => new Promise((resolve) => (connected = resolve)));
    const started = hub.start();
    await hub.close();
    const client = new FakeClient(() => Promise.resolve());
    connected(client);
    await started;
    expect(client.release).toHaveBeenCalledOnce();
  });
});
