import 'server-only'

export class DraftStorageError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function draftStorage<T>(data: Record<string, unknown>): Promise<T> {
  const endpoint = process.env.BLOG_DRAFTS_API_URL
  const key = process.env.BLOG_DRAFTS_API_KEY
  if (!endpoint || !key) throw new DraftStorageError('Draft storage is not configured.', 503)
  let url: URL
  try { url = new URL(endpoint) } catch { throw new DraftStorageError('Draft storage URL is invalid.', 503) }
  if (url.protocol !== 'https:') throw new DraftStorageError('Draft storage URL must use HTTPS.', 503)
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key },
    body: JSON.stringify(data),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  const result: unknown = await response.json()
  if (!response.ok) {
    const error = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
      ? result.error : 'Draft storage request failed.'
    throw new DraftStorageError(error, response.status)
  }
  return result as T
}
