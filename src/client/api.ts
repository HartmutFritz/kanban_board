export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Teamboard did not answer: it could not be reached, took too long, or something in between (a
 * reverse proxy, a captive portal) answered instead.
 */
export class NetworkError extends Error {}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      credentials: 'same-origin',
      signal: init.signal ?? AbortSignal.timeout(15_000),
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    });
  } catch (error) {
    throw new NetworkError('The server could not be reached.', { cause: error });
  }
  if (response.status === 204) return undefined as T;
  // Every answer of the API is JSON, and every error has a message. Anything else comes from a
  // proxy, for example its own 404 page while the application restarts. Taking that for the
  // application's answer would drop boards and queued changes as if they had been deleted.
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new NetworkError('The server could not be reached.', { cause: error });
  }
  if (response.ok) return body as T;
  const message = (body as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') throw new NetworkError('The server could not be reached.');
  throw new ApiError(response.status, message);
}
export const post = (body: unknown): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
});
