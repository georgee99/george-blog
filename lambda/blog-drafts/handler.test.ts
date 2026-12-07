import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, mock } from 'node:test'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { handler } from './handler'

const id = 'a4d485f5-1e3d-4c62-9fc1-3ca31b3eaf01'
const value = {
  fields: { title: '', slug: '', date: '', description: '', tags: [], body: '', imageKey: null },
  number: null, savedFields: '', savedSha: '', published: false,
}

test('authenticated, versioned draft and image lifecycle', async () => {
  process.env.BLOG_DRAFTS_API_KEY = 'test-key'
  process.env.BLOG_DRAFTS_BUCKET = 'test-bucket'
  process.env.AWS_REGION = 'ap-southeast-2'
  process.env.AWS_ACCESS_KEY_ID = 'test-access-key'
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key'
  const objects = new Map<string, { body: Buffer; etag: string; type?: string }>()
  mock.method(S3Client.prototype, 'send', async (command: unknown) => {
    if (command instanceof PutObjectCommand) {
      const { Key, Body, IfMatch, IfNoneMatch, ContentType } = command.input
      assert.ok(Key)
      assert.ok(typeof Body === 'string' || Buffer.isBuffer(Body))
      const existing = objects.get(Key)
      if ((IfNoneMatch === '*' && existing) || (IfMatch && existing?.etag !== IfMatch)) {
        throw { $metadata: { httpStatusCode: 412 } }
      }
      const body = Buffer.from(Body)
      const etag = `"${createHash('md5').update(body).digest('hex')}"`
      objects.set(Key, { body, etag, type: ContentType })
      return { ETag: etag }
    }
    if (command instanceof ListObjectsV2Command) {
      return { Contents: [...objects.keys()].filter((key) => key.startsWith('drafts/')).map((Key) => ({ Key })) }
    }
    if (!(command instanceof HeadObjectCommand || command instanceof GetObjectCommand)) throw new Error('Unexpected S3 command')
    const { Key } = command.input
    assert.ok(Key)
    const existing = objects.get(Key)
    if (!existing) throw { $metadata: { httpStatusCode: 404 } }
    if (command instanceof HeadObjectCommand) return {}
    if (command instanceof GetObjectCommand) {
      return {
        ETag: existing.etag, ContentType: existing.type,
        Body: { transformToString: async () => existing.body.toString(), transformToByteArray: async () => existing.body },
      }
    }
    throw new Error('Unexpected S3 command')
  })
  const request = async (data: Record<string, unknown>, key = 'test-key') => {
    const event: APIGatewayProxyEvent = {
      headers: { 'x-api-key': key }, body: JSON.stringify(data), isBase64Encoded: false,
      multiValueHeaders: {}, httpMethod: 'POST', path: '/blog-drafts', pathParameters: null,
      queryStringParameters: null, multiValueQueryStringParameters: null, stageVariables: null, resource: '/blog-drafts',
      requestContext: {
        accountId: '', apiId: '', authorizer: null, protocol: 'HTTP/1.1', httpMethod: 'POST', path: '/blog-drafts',
        stage: 'test', requestId: '', requestTimeEpoch: 0, resourceId: '', resourcePath: '/blog-drafts',
        identity: {
          accessKey: null, accountId: null, apiKey: null, apiKeyId: null, caller: null, clientCert: null,
          cognitoAuthenticationProvider: null, cognitoAuthenticationType: null, cognitoIdentityId: null,
          cognitoIdentityPoolId: null, principalOrgId: null, sourceIp: '', user: null, userAgent: null, userArn: null,
        },
      },
    }
    const result = await handler(event)
    const body = JSON.parse(result.body) as {
      version: string; lockId: string; imageKey: string; image: string; url: string; uploadUrl?: string; exists?: boolean
      value: { fields: { imageName: string | null; body: string } }; drafts: unknown[]
    }
    return { status: result.statusCode, body }
  }
  try {
    assert.equal((await request({ action: 'list' }, '')).status, 403)
    assert.equal((await request({ action: 'list' }, 'wrong')).status, 403)
    const created = await request({ action: 'save', id, version: null, value })
    assert.equal(created.status, 200)
    assert.equal((await request({ action: 'save', id, version: null, value })).status, 409)
    const edited = { ...value, fields: { ...value.fields, body: 'unfinished' } }
    const saved = await request({ action: 'save', id, version: created.body.version, value: edited })
    assert.equal(saved.status, 200)
    assert.equal((await request({ action: 'save', id, version: created.body.version, value })).status, 409)
    const locked = await request({ action: 'lock', id, version: saved.body.version })
    assert.equal(locked.status, 200)
    assert.equal((await request({ action: 'save', id, version: locked.body.version, value })).status, 409)
    assert.equal((await request({ action: 'unlock', id, version: locked.body.version })).status, 409)
    const released = await request({ action: 'complete', id, version: locked.body.version, lockId: locked.body.lockId, value: edited })
    assert.equal(released.status, 200)
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
    assert.equal((await request({ action: 'image', id, image: 'data:image/png;base64,YQ==' })).status, 400)
    const missingImage = { ...edited, fields: { ...edited.fields, imageKey: `images/${id}/${'a'.repeat(64)}` } }
    assert.equal((await request({ action: 'save', id, version: released.body.version, value: missingImage })).status, 400)
    const uploaded = await request({ action: 'image', id, image })
    assert.equal(uploaded.status, 200)
    assert.equal((await request({ action: 'image', id, image })).body.imageKey, uploaded.body.imageKey)
    const withImage = { ...edited, fields: { ...edited.fields, imageName: 'M40.png', imageKey: uploaded.body.imageKey } }
    const imageSaved = await request({ action: 'save', id, version: released.body.version, value: withImage })
    assert.equal(imageSaved.status, 200)
    const read = await request({ action: 'read', id })
    assert.equal(read.body.image, image)
    assert.equal(read.body.value.fields.imageName, 'M40.png')
    assert.equal(read.body.value.fields.body, 'unfinished')
    assert.equal((await request({ action: 'list' })).body.drafts.length, 1)
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect /></svg>').toString('base64')}`
    const uploadedSvg = await request({ action: 'image', id, image: svg })
    assert.equal(uploadedSvg.status, 200)
    const multi = { ...edited, fields: {
      ...edited.fields,
      images: [
        { name: 'M40.png', kind: 'cat', key: uploaded.body.imageKey },
        { name: 'diagram.svg', kind: 'other', key: uploadedSvg.body.imageKey },
      ],
    } }
    const multiSaved = await request({ action: 'save', id, version: imageSaved.body.version, value: multi })
    assert.equal(multiSaved.status, 200)
    assert.equal((await request({ action: 'read', id })).body.image, '')
    assert.equal((await request({ action: 'read-image', id, version: multiSaved.body.version, imageKey: uploadedSvg.body.imageKey })).body.image, svg)
    const presignedRead = await request({ action: 'presign-read-image', id, version: multiSaved.body.version, imageKey: uploadedSvg.body.imageKey })
    assert.equal(presignedRead.status, 200)
    assert.match(presignedRead.body.url, /^https:\/\/.*test-bucket.*X-Amz-Signature=/)
    assert.equal((await request({ action: 'presign-read-image', id, version: imageSaved.body.version, imageKey: uploadedSvg.body.imageKey })).status, 409)
    assert.equal((await request({ action: 'presign-read-image', id, version: multiSaved.body.version, imageKey: `images/${id}/${'a'.repeat(64)}` })).status, 404)
    const newSha = 'b'.repeat(64)
    const presignedUpload = await request({ action: 'presign-upload', id, contentType: 'image/png', size: 12 * 1024 * 1024, sha256: newSha })
    assert.equal(presignedUpload.status, 200)
    assert.equal(presignedUpload.body.exists, false)
    assert.equal(presignedUpload.body.imageKey, `images/${id}/${newSha}`)
    assert.match(presignedUpload.body.uploadUrl ?? '', /^https:\/\/.*test-bucket.*X-Amz-Signature=/)
    const existingSha = uploaded.body.imageKey.split('/').pop()
    const dedupedUpload = await request({ action: 'presign-upload', id, contentType: 'image/png', size: 100, sha256: existingSha })
    assert.equal(dedupedUpload.status, 200)
    assert.equal(dedupedUpload.body.exists, true)
    assert.equal(dedupedUpload.body.uploadUrl, undefined)
    assert.equal((await request({ action: 'presign-upload', id, contentType: 'image/png', size: 16 * 1024 * 1024, sha256: newSha })).status, 400)
    assert.equal((await request({ action: 'read-image', id, version: imageSaved.body.version, imageKey: uploadedSvg.body.imageKey })).status, 409)
    assert.equal((await request({ action: 'read-image', id, version: multiSaved.body.version, imageKey: `images/${id}/${'a'.repeat(64)}` })).status, 404)
    const duplicate = { ...multi, fields: { ...multi.fields, images: [...multi.fields.images, { ...multi.fields.images[0], name: 'm40.PNG' }] } }
    assert.equal((await request({ action: 'save', id, version: multiSaved.body.version, value: duplicate })).status, 400)
    const tooMany = { ...multi, fields: { ...multi.fields, images: Array.from({ length: 11 }, (_, i) => ({ name: `${i}.png`, kind: 'cat', key: uploaded.body.imageKey })) } }
    assert.equal((await request({ action: 'save', id, version: multiSaved.body.version, value: tooMany })).status, 400)
    const multiLock = await request({ action: 'lock', id, version: multiSaved.body.version })
    assert.equal(multiLock.status, 200)
    assert.equal((await request({ action: 'complete', id, version: multiLock.body.version, lockId: multiLock.body.lockId, value: { ...multi, fields: { ...multi.fields, images: [] } } })).status, 400)
    const multiReleased = await request({ action: 'complete', id, version: multiLock.body.version, lockId: multiLock.body.lockId, value: multi })
    assert.equal(multiReleased.status, 200)
    assert.equal((await request({ action: 'delete', id, version: multiReleased.body.version })).status, 200)
    assert.equal((await request({ action: 'read', id })).status, 404)
    assert.equal((await request({ action: 'list' })).body.drafts.length, 0)
    assert.equal(objects.has(uploaded.body.imageKey), true)
  } finally {
    mock.restoreAll()
    delete process.env.BLOG_DRAFTS_API_KEY
    delete process.env.BLOG_DRAFTS_BUCKET
    delete process.env.AWS_REGION
    delete process.env.AWS_ACCESS_KEY_ID
    delete process.env.AWS_SECRET_ACCESS_KEY
  }
})
