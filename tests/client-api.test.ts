import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, NetworkError } from '../src/client/api';

const answer = (response: Response) => vi.stubGlobal('fetch', async () => response);

describe('API client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns JSON, and nothing for an empty answer', async () => {
    answer(Response.json({ id: 'board' }));
    expect(await api('/boards')).toEqual({ id: 'board' });
    answer(new Response(null, { status: 204 }));
    expect(await api('/boards')).toBeUndefined();
  });

  it("reports the application's own errors with their status", async () => {
    answer(Response.json({ message: 'Board not found.' }, { status: 404 }));
    const error = await api('/boards/x').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, message: 'Board not found.' });
  });

  it('treats answers of a proxy as an unreachable server, so nothing counts as deleted', async () => {
    const html = { 'Content-Type': 'text/html' };
    for (const response of [
      new Response('404 page not found', { status: 404 }),
      new Response('<h1>Bad gateway</h1>', { status: 502, headers: html }),
      new Response('<h1>Sign in to this network</h1>', { headers: html }),
      Response.json({ error: 'forbidden' }, { status: 403 }),
    ]) {
      answer(response);
      await expect(api('/boards/x')).rejects.toBeInstanceOf(NetworkError);
    }
  });
});
