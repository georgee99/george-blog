import { NextRequest, NextResponse } from 'next/server'
import OpenAI from 'openai'
import { requireAdminApi } from '@/lib/admin-auth'
import { readBytes, RequestError } from '@/lib/blog-admin/request'
import { createCatCutout } from '@/lib/blog-admin/cat-cutout'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 180

const headers = { 'Cache-Control': 'no-store' }
const MAX_INPUT_BYTES = 3 * 1024 * 1024
export async function POST(req: NextRequest) {
  const denied = await requireAdminApi()
  if (denied) return denied
  if (!req.headers.get('origin') || req.headers.get('origin') !== req.nextUrl.origin) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403, headers })
  }
  if (req.headers.get('content-type') !== 'image/jpeg') {
    return NextResponse.json({ error: 'Expected a JPEG image.' }, { status: 415, headers })
  }
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json({ error: 'OpenAI is not configured on the server.' }, { status: 503, headers })
  }

  try {
    const bytes = await readBytes(req, MAX_INPUT_BYTES)
    if (!bytes.length) throw new RequestError('Choose an image.', 400)
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: 150_000 })
    const output = await createCatCutout(bytes, client)
    return new NextResponse(new Uint8Array(output), { headers: { ...headers, 'Content-Type': 'image/png' } })
  } catch (error) {
    if (error instanceof RequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers })
    }
    if (error instanceof OpenAI.APIError) {
      const message = error.status === 401 || error.status === 403
        ? 'OpenAI rejected the request. Check the API key and image model access.'
        : error.status === 429
          ? 'OpenAI rate limit or usage limit reached. Check your account and try again later.'
          : 'OpenAI could not process this image. Try again later.'
      return NextResponse.json({ error: message }, { status: 502, headers })
    }
    console.error('Cat cutout request failed.')
    return NextResponse.json({ error: 'Could not create a transparent cat image. Try again.' }, { status: 500, headers })
  }
}
