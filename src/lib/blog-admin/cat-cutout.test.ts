import assert from 'node:assert/strict'
import test from 'node:test'
import OpenAI from 'openai'
import sharp from 'sharp'
import { createCatCutout } from './cat-cutout'
import { RequestError } from './request'

const jpeg = () => sharp({ create: { width: 4, height: 4, channels: 3, background: '#aabbcc' } }).jpeg().toBuffer()

test('rejects invalid and oversized images before calling OpenAI', async () => {
  let calls = 0
  const client = new OpenAI({ apiKey: 'test', maxRetries: 0, fetch: async () => { calls++; throw new Error('Unexpected request') } })
  await assert.rejects(createCatCutout(Buffer.from('not a jpeg'), client), RequestError)
  const large = await sharp({ create: { width: 2049, height: 1, channels: 3, background: '#fff' } }).jpeg().toBuffer()
  await assert.rejects(createCatCutout(large, client), RequestError)
  assert.equal(calls, 0)
})

test('returns a transparent PNG and rejects opaque provider output', async () => {
  const transparent = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]), {
    raw: { width: 2, height: 1, channels: 4 },
  }).png().toBuffer()
  const opaque = await sharp({ create: { width: 2, height: 1, channels: 3, background: '#fff' } }).png().toBuffer()
  let response = transparent
  const client = new OpenAI({
    apiKey: 'test', maxRetries: 0,
    fetch: async () => Response.json({ created: 1, data: [{ b64_json: response.toString('base64') }] }),
  })
  const output = await createCatCutout(await jpeg(), client)
  assert.equal((await sharp(output).metadata()).hasAlpha, true)
  response = opaque
  await assert.rejects(createCatCutout(await jpeg(), client), /invalid or too large/)
})

test('surfaces provider failures and missing image data', async () => {
  const client = new OpenAI({
    apiKey: 'test', maxRetries: 0,
    fetch: async () => new Response('{}', { status: 429 }),
  })
  await assert.rejects(createCatCutout(await jpeg(), client), OpenAI.APIError)
  const empty = new OpenAI({ apiKey: 'test', maxRetries: 0, fetch: async () => Response.json({ created: 1, data: [] }) })
  await assert.rejects(createCatCutout(await jpeg(), empty), /empty/)
})
