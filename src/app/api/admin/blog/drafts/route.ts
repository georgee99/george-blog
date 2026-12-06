import { NextRequest, NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/admin-auth'
import { draftStorage, DraftStorageError } from '@/lib/blog-admin/drafts-client'
import { readJson, RequestError } from '@/lib/blog-admin/request'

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
    if (!['list', 'read', 'save', 'delete', 'image', 'unlock'].includes(String(request.action))) {
      return NextResponse.json({ error: 'Invalid action.' }, { status: 400, headers })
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
