import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { requireAdminApi } from '@/lib/admin-auth'
import { validateBody, validateDraft } from '@/lib/blog-admin/content'
import { imageType, imageUrl, oraclePath, validImageName } from '@/lib/blog-admin/image'
import { optimizeCatOracleImage } from '@/lib/cat-oracle-image'
import { draftStorage, DraftStorageError } from '@/lib/blog-admin/drafts-client'
import type { StoredDraft, StoredDraftResult } from '@/lib/blog-admin/drafts'
import { GithubError, installationToken, listDrafts, loadDraft, previewStatus, publishDraft, savePreview } from '@/lib/blog-admin/github'
import { readJson, RequestError } from '@/lib/blog-admin/request'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const headers = { 'Cache-Control': 'no-store' }
const maxBody = 4096

function failure(error: unknown) {
  if (error instanceof GithubError) return NextResponse.json({ error: error.message }, { status: error.status, headers })
  if (error instanceof DraftStorageError) return NextResponse.json({ error: error.message }, { status: error.status, headers })
  console.error('Blog admin request failed:', error instanceof Error ? error.message : 'Unknown error')
  return NextResponse.json({ error: 'The request failed. Check the server logs and try again.' }, { status: 500, headers })
}

function validSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && slug.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
}

export async function GET(req: NextRequest) {
  const denied = await requireAdminApi()
  if (denied) return denied
  const action = req.nextUrl.searchParams.get('action')
  if (action === 'list') {
    try {
      return NextResponse.json(await listDrafts(await installationToken()), { headers })
    } catch (error) {
      return failure(error)
    }
  }
  const number = Number(req.nextUrl.searchParams.get('number'))
  const slug = req.nextUrl.searchParams.get('slug')
  if (!Number.isSafeInteger(number) || number < 1 || !validSlug(slug)) {
    return NextResponse.json({ error: 'Invalid draft.' }, { status: 400, headers })
  }
  try {
    const token = await installationToken()
    return NextResponse.json(action === 'load' ? await loadDraft(token, number, slug) : await previewStatus(token, number, slug), { headers })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireAdminApi()
  if (denied) return denied
  if (!req.headers.get('origin') || req.headers.get('origin') !== req.nextUrl.origin) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403, headers })
  }
  let data: Record<string, unknown>
  try {
    const parsed = await readJson(req, maxBody)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid request.')
    data = parsed as Record<string, unknown>
  } catch (error) {
    return NextResponse.json({ error: error instanceof RequestError ? error.message : 'Invalid JSON request.' }, { status: error instanceof RequestError ? error.status : 400, headers })
  }

  if (!['preview', 'publish'].includes(String(data.action)) || typeof data.id !== 'string' || typeof data.version !== 'string') {
    return NextResponse.json({ error: 'Invalid action or draft version.' }, { status: 400, headers })
  }
  const id = data.id
  let lock: { version: string; lockId: string; value: StoredDraft } | undefined
  let githubStarted = false
  try {
    const acquired = await draftStorage<{ version: string; lockId: string; value: StoredDraft }>({ action: 'lock', id, version: data.version })
    lock = acquired
    const stored = await draftStorage<StoredDraftResult>({ action: 'read', id })
    if (stored.version !== acquired.version) throw new DraftStorageError('Draft changed during the operation.', 409)
    if (stored.value.published) throw new DraftStorageError('This draft has already been published.', 409)
    let draft
    try { draft = validateDraft(stored.value.fields) } catch (error) {
      throw new DraftStorageError(error instanceof Error ? error.message : 'Invalid draft.', 400)
    }
    const token = await installationToken()
    let updated: StoredDraft
    let result: { number: number; sha: string; pullUrl?: string }
    if (data.action === 'publish') {
      if (!stored.value.number || !stored.value.savedSha ||
          stored.value.savedFields !== JSON.stringify(stored.value.fields)) {
        throw new DraftStorageError('Save and preview the latest draft before publishing.', 409)
      }
      await publishDraft(token, stored.value.number, draft.slug, stored.value.savedSha, () => { githubStarted = true })
      result = { number: stored.value.number, sha: stored.value.savedSha }
      updated = { ...stored.value, published: true }
    } else {
      const name = stored.value.fields.imageName
      if (name !== null && !validImageName(name)) throw new DraftStorageError('Invalid image filename.', 400)
      const type = name === null ? 'png' : imageType(name)
      try { await validateBody(draft.body, imageUrl(name, draft.slug)) } catch (error) {
        throw new DraftStorageError(error instanceof Error ? error.message : 'Invalid article.', 400)
      }
      if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(stored.image)) {
        throw new DraftStorageError('Upload a PNG, JPEG or WebP cat image.', 400)
      }
      const original = Buffer.from(stored.image.slice(stored.image.indexOf(',') + 1), 'base64')
      if (!original.length || original.length > 2 * 1024 * 1024) throw new DraftStorageError('The image must be no larger than 2 MB.', 400)
      let image: Buffer
      let optimized: Buffer | null = null
      try {
        const source = sharp(original, { limitInputPixels: 20_000_000 })
        const metadata = await source.metadata()
        if (!type || metadata.format !== type || !stored.image.startsWith(`data:image/${type};base64,`)) {
          throw new DraftStorageError('The filename extension must match the uploaded image format.', 400)
        }
        image = await source.rotate().toFormat(type).toBuffer()
        if (oraclePath(name)) optimized = await optimizeCatOracleImage(image).toBuffer()
      } catch (error) {
        if (error instanceof DraftStorageError) throw error
        throw new DraftStorageError('The cat image could not be decoded. Choose a valid image under 20 million pixels.', 400)
      }
      if (image.length > 2 * 1024 * 1024) throw new DraftStorageError('The converted image is too large; use a smaller image.', 400)
      if (stored.value.number && stored.value.savedSha) {
        const status = await previewStatus(token, stored.value.number, draft.slug)
        if (status.sha !== stored.value.savedSha) throw new DraftStorageError('The branch changed outside this editor. Recover the pull request before updating it.', 409)
      }
      result = await savePreview(token, draft, image, name, optimized, stored.value.number ?? undefined, stored.value.savedSha || undefined, () => { githubStarted = true })
      updated = { ...stored.value, number: result.number, savedSha: result.sha, savedFields: JSON.stringify(stored.value.fields) }
    }
    const completed = await draftStorage<{ version: string }>({ action: 'complete', id, version: acquired.version, lockId: acquired.lockId, value: updated })
    return NextResponse.json({ ...result, version: completed.version, value: updated }, { headers })
  } catch (error) {
    if (lock && !githubStarted) {
      try {
        await draftStorage({ action: 'complete', id, version: lock.version, lockId: lock.lockId, value: lock.value })
      } catch (unlockError) {
        console.error('Could not release draft lock:', unlockError instanceof Error ? unlockError.message : 'Unknown error')
        return NextResponse.json({ error: 'The operation failed and the draft remains locked. Check GitHub and recover the draft after 10 minutes.' }, { status: 503, headers })
      }
    } else if (lock) {
      console.error('GitHub operation outcome may be uncertain:', error instanceof Error ? error.message : 'Unknown error')
      const detail = error instanceof GithubError ? ` ${error.message}` : ''
      return NextResponse.json({ error: `The GitHub operation may have completed, but could not be confirmed or saved. Check GitHub before recovering this draft after 10 minutes.${detail}` }, { status: 503, headers })
    }
    return failure(error)
  }
}
