import { NextRequest, NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/admin-auth'
import { draftStorage, DraftStorageError } from '@/lib/blog-admin/drafts-client'
import { readJson, RequestError } from '@/lib/blog-admin/request'
import { validateSvg } from '@/lib/blog-admin/svg'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const headers = { 'Cache-Control': 'no-store' }

export async function POST(req: NextRequest) {
  const denied = await requireAdminApi()
  if (denied) return denied
  if (!req.headers.get('origin') || req.headers.get('origin') !== req.nextUrl.origin) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403, headers })
  }
  try {
    const data = await readJson(req, 3 * 1024 * 1024)
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400, headers })
    }
    const request = data as Record<string, unknown>
    if (!['list', 'read', 'read-image', 'presign-upload', 'presign-read-image', 'save', 'delete', 'image', 'unlock'].includes(String(request.action))) {
      return NextResponse.json({ error: 'Invalid action.' }, { status: 400, headers })
    }
    if (request.action === 'image' && typeof request.image === 'string' && request.image.startsWith('data:image/svg+xml;base64,')) {
      try {
        const encoded = request.image.slice('data:image/svg+xml;base64,'.length)
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid SVG encoding.')
        const bytes = Buffer.from(encoded, 'base64')
        if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new Error('SVG must be no larger than 2 MB.')
        validateSvg(bytes)
      } catch (error) {
        throw new RequestError(error instanceof Error ? `Invalid SVG: ${error.message}` : 'Invalid SVG.', 400)
      }
    }
    return NextResponse.json(await draftStorage(request), { headers })
  } catch (error) {
    if (error instanceof RequestError || error instanceof DraftStorageError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers })
    }
    console.error('Blog draft storage request failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Draft storage request failed. Check the server logs.' }, { status: 500, headers })
  }
}
