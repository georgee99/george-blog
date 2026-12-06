import { createHash, randomUUID, timingSafeEqual } from 'crypto'
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda'
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const s3 = new S3Client({})
const maxImage = 2 * 1024 * 1024
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function json(statusCode: number, body: object): APIGatewayProxyResult {
  return { statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) }
}

function authorised(event: APIGatewayProxyEvent): boolean {
  const expected = process.env.BLOG_DRAFTS_API_KEY
  const provided = Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === 'x-api-key')?.[1]
  if (!expected || !provided) return false
  return timingSafeEqual(createHash('sha256').update(expected).digest(), createHash('sha256').update(provided).digest())
}

class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestError('Invalid request.', 400)
  return value as Record<string, unknown>
}

function checkString(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit
}

function validateValue(value: unknown, id: string) {
  const data = object(value)
  const fields = object(data.fields)
  const imageKey = fields.imageKey
  const imageName = fields.imageName ?? null
  if (!checkString(fields.title, 200) || !checkString(fields.slug, 64) ||
      !checkString(fields.date, 32) || !checkString(fields.description, 500) ||
      !checkString(fields.body, 100000) || !Array.isArray(fields.tags) ||
      fields.tags.length > 20 || fields.tags.some((tag) => !checkString(tag, 50)) ||
      !(imageName === null || (checkString(imageName, 200) && imageName.length > 0 && !/[\/\\\x00-\x1f]/.test(imageName))) ||
      !(imageKey === null || (typeof imageKey === 'string' && new RegExp(`^images/${id}/[0-9a-f]{64}$`).test(imageKey))) ||
      !(data.number === null || (Number.isSafeInteger(data.number) && Number(data.number) > 0)) ||
      !checkString(data.savedFields, 1000000) || !checkString(data.savedSha, 40) ||
      !(data.savedSha === '' || /^[0-9a-f]{40}$/.test(data.savedSha)) ||
      typeof data.published !== 'boolean') {
    throw new RequestError('Invalid draft data.', 400)
  }
  return {
    fields: { title: fields.title, slug: fields.slug, date: fields.date, description: fields.description, tags: fields.tags, body: fields.body, imageName, imageKey },
    number: data.number, savedFields: data.savedFields, savedSha: data.savedSha, published: data.published,
  }
}

function s3Status(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return undefined
  const metadata = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
  return metadata?.httpStatusCode
}

function mediaType(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  if (!authorised(event)) return json(403, { error: 'Forbidden.' })
  const bucket = process.env.BLOG_DRAFTS_BUCKET
  if (!bucket) {
    console.error('BLOG_DRAFTS_BUCKET is not configured.')
    return json(500, { error: 'Draft storage is not configured.' })
  }
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body ?? ''
    if (Buffer.byteLength(raw) > 3 * 1024 * 1024) throw new RequestError('Request is too large.', 413)
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { throw new RequestError('Invalid JSON.', 400) }
    const data = object(parsed)
    if (data.action === 'list') {
      if (data.cursor !== undefined && !checkString(data.cursor, 2048)) throw new RequestError('Invalid cursor.', 400)
      const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'drafts/', MaxKeys: 50, ContinuationToken: data.cursor as string | undefined }))
      const drafts = await Promise.all((page.Contents ?? []).map(async (item) => {
        if (!item.Key || !/^drafts\/[0-9a-f-]+\.json$/i.test(item.Key)) return null
        const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: item.Key }))
        if (!result.Body) throw new Error('Draft object has no body.')
        const record = JSON.parse(await result.Body.transformToString())
        if (record.deleted) return null
        return { id: item.Key.slice(7, -5), title: record.value.fields.title, updatedAt: record.updatedAt, published: record.value.published }
      }))
      return json(200, { drafts: drafts.filter(Boolean), cursor: page.NextContinuationToken ?? null })
    }

    if (typeof data.id !== 'string' || !idPattern.test(data.id)) throw new RequestError('Invalid draft ID.', 400)
    const id = data.id
    const key = `drafts/${id}.json`
    if (data.action === 'image') {
      if (typeof data.image !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data.image)) {
        throw new RequestError('Invalid image.', 400)
      }
      const [prefix, encoded] = data.image.split(',')
      const bytes = Buffer.from(encoded, 'base64')
      const type = mediaType(bytes)
      if (!bytes.length || bytes.length > maxImage || !type || prefix !== `data:${type};base64`) {
        throw new RequestError('Choose a valid PNG, JPEG or WebP image no larger than 2 MB.', 400)
      }
      const imageKey = `images/${id}/${createHash('sha256').update(bytes).digest('hex')}`
      try {
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: imageKey, Body: bytes, ContentType: type, IfNoneMatch: '*' }))
      } catch (error) {
        if (s3Status(error) !== 412) throw error
      }
      return json(200, { imageKey })
    }
    if (data.action === 'read') {
      let result
      try { result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })) } catch (error) {
        if (s3Status(error) === 404) throw new RequestError('Draft not found.', 404)
        throw error
      }
      if (!result.Body || !result.ETag) throw new Error('Draft object is incomplete.')
      const record = JSON.parse(await result.Body.transformToString())
      if (record.deleted) throw new RequestError('Draft not found.', 404)
      const value = validateValue(record.value, id)
      let image = ''
      if (value.fields.imageKey) {
        const stored = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: value.fields.imageKey as string }))
        if (!stored.Body || !stored.ContentType) throw new Error('Draft image is incomplete.')
        image = `data:${stored.ContentType};base64,${Buffer.from(await stored.Body.transformToByteArray()).toString('base64')}`
      }
      return json(200, { id, value, image, version: result.ETag, lockedAt: record.lockedAt ?? null })
    }
    if (data.action === 'lock' || data.action === 'complete' || data.action === 'unlock') {
      if (!checkString(data.version, 128) || !data.version) throw new RequestError('Invalid draft version.', 400)
      const current = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      if (!current.Body || !current.ETag) throw new Error('Draft object is incomplete.')
      if (current.ETag !== data.version) throw new RequestError('This draft changed elsewhere. Copy your changes before reopening it.', 409)
      const record = JSON.parse(await current.Body.transformToString())
      if (record.deleted) throw new RequestError('Draft not found.', 404)
      const currentValue = validateValue(record.value, id)
      let updated: object
      let lockId: string | undefined
      if (data.action === 'lock') {
        if (record.lockId) throw new RequestError('This draft has an operation in progress.', 409)
        lockId = randomUUID()
        updated = { value: currentValue, updatedAt: record.updatedAt, revision: randomUUID(), lockId, lockedAt: new Date().toISOString() }
      } else if (data.action === 'complete') {
        if (typeof data.lockId !== 'string' || record.lockId !== data.lockId) throw new RequestError('Invalid operation lock.', 409)
        const value = validateValue(data.value, id)
        if (value.fields.imageKey !== currentValue.fields.imageKey) throw new RequestError('Cannot change the image while completing an operation.', 400)
        updated = { value, updatedAt: new Date().toISOString(), revision: randomUUID() }
      } else {
        if (!record.lockId || typeof record.lockedAt !== 'string' || Date.now() - Date.parse(record.lockedAt) < 10 * 60 * 1000) {
          throw new RequestError('The operation lock cannot be recovered yet.', 409)
        }
        updated = { value: currentValue, updatedAt: new Date().toISOString(), revision: randomUUID() }
      }
      try {
        const result = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(updated), ContentType: 'application/json', IfMatch: current.ETag }))
        if (!result.ETag) throw new Error('Draft save did not return a version.')
        return json(200, { version: result.ETag, value: currentValue, ...(lockId ? { lockId } : {}) })
      } catch (error) {
        if (s3Status(error) === 409 || s3Status(error) === 412) throw new RequestError('This draft changed elsewhere. Copy your changes before reopening it.', 409)
        throw error
      }
    }
    if (data.action === 'save' || data.action === 'delete') {
      if (!(data.version === null || (checkString(data.version, 128) && data.version.length > 0))) throw new RequestError('Invalid draft version.', 400)
      if (data.action === 'delete' && data.version === null) throw new RequestError('Invalid draft version.', 400)
      const value = data.action === 'save' ? validateValue(data.value, id) : undefined
      if (data.version !== null) {
        const current = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        if (!current.Body || !current.ETag) throw new Error('Draft object is incomplete.')
        if (current.ETag !== data.version) throw new RequestError('This draft changed elsewhere. Copy your changes before reopening it.', 409)
        const record = JSON.parse(await current.Body.transformToString())
        if (record.deleted) throw new RequestError('Draft not found.', 404)
        if (record.lockId) throw new RequestError('This draft has an operation in progress.', 409)
      }
      if (value?.fields.imageKey) {
        try { await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: value.fields.imageKey as string })) } catch (error) {
          if (s3Status(error) === 404) throw new RequestError('The draft image has not been saved.', 400)
          throw error
        }
      }
      const record = data.action === 'delete' ? { deleted: true, revision: randomUUID() } : { value, updatedAt: new Date().toISOString(), revision: randomUUID() }
      try {
        const result = await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: JSON.stringify(record), ContentType: 'application/json',
          ...(data.version === null ? { IfNoneMatch: '*' } : { IfMatch: data.version as string }),
        }))
        if (!result.ETag) throw new Error('Draft save did not return a version.')
        return json(200, { version: result.ETag })
      } catch (error) {
        if (s3Status(error) === 409 || s3Status(error) === 412) throw new RequestError('This draft changed elsewhere. Copy your changes before reopening it.', 409)
        throw error
      }
    }
    throw new RequestError('Invalid action.', 400)
  } catch (error) {
    if (error instanceof RequestError) return json(error.status, { error: error.message })
    console.error('Draft storage request failed:', error instanceof Error ? error.message : 'Unknown error')
    return json(500, { error: 'Draft storage failed. Check service logs.' })
  }
}
