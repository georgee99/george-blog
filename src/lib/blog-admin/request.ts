import { NextRequest } from 'next/server'

export class RequestError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

export async function readBytes(req: NextRequest, limit: number): Promise<Buffer> {
  const length = req.headers.get('content-length')
  if (length && Number(length) > limit) throw new RequestError('Request is too large.', 413)
  if (!req.body) throw new RequestError('Request body is missing.', 400)
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw new RequestError('Request is too large.', 413)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks, bytes)
  } finally {
    reader.releaseLock()
  }
}

export async function readJson(req: NextRequest, limit: number): Promise<unknown> {
  const length = req.headers.get('content-length')
  if (length && Number(length) > limit) throw new RequestError('Request is too large.', 413)
  if (!req.body) throw new RequestError('Invalid JSON request.', 400)
  const reader = req.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw new RequestError('Request is too large.', 413)
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return JSON.parse(text) as unknown
  } catch (error) {
    if (error instanceof RequestError) throw error
    throw new RequestError('Invalid JSON request.', 400)
  } finally {
    reader.releaseLock()
  }
}
