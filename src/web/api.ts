// One place for talking to the server. The session cookie is sent automatically.

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code)
  }
}

export class NetworkError extends Error {}

let onUnauthenticated: () => void = () => {}

// main.ts says what to do when the server answers 401 (show the passkey screen).
export function setUnauthenticatedHandler(fn: () => void): void {
  onUnauthenticated = fn
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      ...init,
      headers: init.body ? { 'Content-Type': 'application/json', ...init.headers } : init.headers,
    })
  } catch {
    throw new NetworkError('network')
  }
  if (res.status === 401) {
    onUnauthenticated()
    throw new ApiError(401, 'unauthenticated')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? 'error')
  return data as T
}

export function postJson<T>(path: string, body: unknown = {}): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) })
}
