import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { readBytes, readJson, RequestError } from './request'

test('limits streamed binary bodies without relying on content-length', async () => {
  const request = new NextRequest('http://localhost/api', { method: 'POST', body: 'a'.repeat(100) })
  await assert.rejects(readBytes(request, 20), (error) => error instanceof RequestError && error.status === 413)
  const small = new NextRequest('http://localhost/api', { method: 'POST', body: 'photo' })
  assert.equal((await readBytes(small, 20)).toString(), 'photo')
})

test('limits streamed JSON even without a content-length header', async () => {
  const request = new NextRequest('http://localhost/api', { method: 'POST', body: JSON.stringify({ text: 'a'.repeat(100) }) })
  await assert.rejects(readJson(request, 20), (error) => error instanceof RequestError && error.status === 413)
})

test('rejects invalid JSON and accepts a bounded body', async () => {
  await assert.rejects(readJson(new NextRequest('http://localhost/api', { method: 'POST', body: '{' }), 20), /Invalid JSON/)
  assert.deepEqual(await readJson(new NextRequest('http://localhost/api', { method: 'POST', body: '{"a":1}' }), 20), { a: 1 })
})
