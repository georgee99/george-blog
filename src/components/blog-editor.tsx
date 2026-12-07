'use client'

import { useEffect, useRef, useState } from 'react'
import { validateBlogPreview } from '@/app/admin/blog/actions'
import WritingPreview from '@/components/writing-preview'
import CatCutout from '@/components/cat-cutout'
import { tagKey, tagOptions } from '@/lib/blog-admin/tags'
import { imagePath, imageTag, imageType, imageUrl as draftImageUrl, insertUploadedImage, MAX_IMAGE_BYTES, validImageName, type ImageKind } from '@/lib/blog-admin/image'
import { storedImages, type StoredDraft, type StoredDraftResult } from '@/lib/blog-admin/drafts'
import { validateSvg } from '@/lib/blog-admin/svg'

interface EditorImage {
  name: string | null
  kind: ImageKind
  previewUrl: string
  contentType: string
  size: number
  sha256: string
  blob?: Blob
}

interface SavedImage extends EditorImage {
  key: string
}

function serializeEditorFields(values: Fields) {
  return {
    title: values.title,
    slug: values.slug,
    date: values.date,
    description: values.description,
    tags: values.tags,
    body: values.body,
    images: values.images.map(({ name, kind, sha256 }) => ({ name, kind, sha256 })),
  }
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

interface Fields {
  title: string
  slug: string
  date: string
  description: string
  tags: string[]
  body: string
  images: EditorImage[]
}

interface Status {
  state: 'pending' | 'ready' | 'failed'
  sha: string
  pullUrl: string
  url: string | null
}

interface RemoteDraft {
  number: number
  title: string
  slug: string
  pullUrl: string
}

interface CloudDraft {
  id: string
  title: string
  updatedAt: string
  published: boolean
}

interface LoadedDraft {
  draft: { title: string; slug: string; date: string; description: string; tags: string[]; body: string }
  images: Array<{ name: string | null; kind: ImageKind }>
  sha: string
  number: number
}

const empty: Fields = { title: '', slug: '', date: '', description: '', tags: [], body: '', images: [] }
const input = 'mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100'
const button = 'rounded-md border border-neutral-300 px-4 py-2 text-sm hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700'
const draftCard = 'group flex w-full items-center justify-between gap-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-left transition-colors hover:border-neutral-400 hover:bg-neutral-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:border-neutral-500 dark:hover:bg-neutral-800'

async function storage<T>(data: object): Promise<T> {
  return responseJson<T>(await fetch('/api/admin/blog/drafts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  }))
}

async function responseJson<T>(response: Response): Promise<T> {
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`)
  return data as T
}

export default function BlogEditor({ existingTags }: { existingTags: string[] }) {
  const [fields, setFields] = useState<Fields>(empty)
  const [number, setNumber] = useState<number | null>(null)
  const [savedFields, setSavedFields] = useState('')
  const [savedSha, setSavedSha] = useState('')
  const [status, setStatus] = useState<Status | null>(null)
  const [renderError, setRenderError] = useState('')
  const [error, setError] = useState('')
  const [statusError, setStatusError] = useState('')
  const [storageError, setStorageError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [published, setPublished] = useState(false)
  const [drafts, setDrafts] = useState<RemoteDraft[] | null>(null)
  const [cloudDrafts, setCloudDrafts] = useState<CloudDraft[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [durableSnapshot, setDurableSnapshot] = useState('')
  const [durableImages, setDurableImages] = useState<SavedImage[]>([])
  const [imageKind, setImageKind] = useState<ImageKind>('cat')
  const [lockedAt, setLockedAt] = useState<string | null>(null)
  const [newTag, setNewTag] = useState('')
  const [tagError, setTagError] = useState('')
  const textarea = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<number | null>(null)
  const store = useRef<{ id: string; version: string | null; images: SavedImage[]; last: string; blocked: boolean; queue: Promise<void> }>({
    id: '', version: null, images: [], last: '', blocked: false, queue: Promise.resolve(),
  })
  const { images: currentImages, ...textFields } = fields
  const snapshotImages = currentImages.map((image) => {
    const saved = durableImages.find((item) => item.name === image.name && item.kind === image.kind && item.sha256 === image.sha256)
    return { name: image.name, kind: image.kind, key: saved?.key ?? null }
  })
  const snapshot = JSON.stringify({ ...textFields, images: snapshotImages })
  const dirty = snapshotImages.some((image) => !image.key) || snapshot !== savedFields
  const currentSnapshot = JSON.stringify({ fields: serializeEditorFields(fields), number, savedFields, savedSha, published })
  const hasContent = Boolean(fields.title || fields.slug || fields.date || fields.description || fields.tags.length || fields.body || fields.images.length || number)

  useEffect(() => {
    store.current.id = crypto.randomUUID()
    setLoaded(true)
  }, [])

  async function saveDraft(values: Fields, pr: number | null, previewFields: string, sha: string, isPublished: boolean) {
    const state = store.current
    const raw = JSON.stringify({ fields: serializeEditorFields(values), number: pr, savedFields: previewFields, savedSha: sha, published: isPublished })
    const operation = state.queue.catch(() => {}).then(async () => {
      if (state.blocked) throw new Error('This draft changed elsewhere. Copy your changes before reopening it.')
      if (raw === state.last && state.version) return
      setSaveState('saving')
      const savedImages: SavedImage[] = []
      for (const image of values.images) {
        const saved = state.images.find((item) => item.name === image.name && item.kind === image.kind && item.sha256 === image.sha256)
        let key = saved?.key
        if (!key) {
          const presigned = await storage<{ imageKey: string; uploadUrl?: string; exists?: boolean }>({
            action: 'presign-upload',
            id: state.id,
            contentType: image.contentType,
            size: image.size,
            sha256: image.sha256,
          })
          if (!presigned.exists && presigned.uploadUrl) {
            if (!image.blob) throw new Error('Image data is missing. Re-upload the image.')
            const put = await fetch(presigned.uploadUrl, {
              method: 'PUT',
              headers: { 'Content-Type': image.contentType },
              body: image.blob,
            })
            if (!put.ok) throw new Error('Could not upload the image to storage.')
          }
          key = presigned.imageKey
        }
        savedImages.push({ ...image, key })
      }
      state.images = savedImages
      setDurableImages(savedImages)
      const storedFields = {
        title: values.title, slug: values.slug, date: values.date, description: values.description,
        tags: values.tags, body: values.body, images: savedImages.map(({ name, kind, key }) => ({ name, kind, key })),
      }
      const value: StoredDraft = { fields: storedFields, number: pr, savedFields: previewFields, savedSha: sha, published: isPublished }
      try {
        const result = await storage<{ version: string }>({ action: 'save', id: state.id, version: state.version, value })
        state.version = result.version
      } catch (error) {
        if (error instanceof Error && error.message.includes('changed elsewhere')) state.blocked = true
        throw error
      }
      const durable = JSON.stringify({ fields: serializeEditorFields(values), number: pr, savedFields: previewFields, savedSha: sha, published: isPublished })
      state.last = durable
      setDurableSnapshot(durable)
      setSaveState('saved')
      setStorageError('')
    })
    state.queue = operation
    try { await operation } catch (error) {
      setSaveState('error')
      setStorageError(error instanceof Error ? error.message : 'Could not save the draft.')
      throw error
    }
  }

  useEffect(() => {
    if (!loaded || !hasContent || lockedAt || busy) return
    timer.current = window.setTimeout(() => {
      void saveDraft(fields, number, savedFields, savedSha, published).catch(() => {})
    }, 1500)
    return () => { if (timer.current !== null) window.clearTimeout(timer.current) }
  }, [fields, number, savedFields, savedSha, published, loaded, hasContent, lockedAt, busy])

  useEffect(() => {
    if (!hasContent || (currentSnapshot === durableSnapshot && saveState !== 'saving')) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasContent, currentSnapshot, durableSnapshot, saveState])

  useEffect(() => {
    if (!fields.body.trim()) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const result = await validateBlogPreview(fields.body)
        if (cancelled) return
        if (result.error) throw new Error(result.error)
        setRenderError('')
      } catch (err) {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : 'Could not render preview.')
        }
      }
    }, 600)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [fields.body])

  useEffect(() => {
    if (!number || !fields.slug || published) return
    const controller = new AbortController()
    async function refresh() {
      try {
        const params = new URLSearchParams({ number: String(number), slug: fields.slug })
        const response = await fetch(`/api/admin/blog?${params}`, { cache: 'no-store', signal: controller.signal })
        setStatus(await responseJson<Status>(response))
        setStatusError('')
      } catch (err) {
        if (!controller.signal.aborted) setStatusError(err instanceof Error ? err.message : 'Could not check deployment.')
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 10_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [number, fields.slug, published])

  function update(key: 'title' | 'slug' | 'date' | 'description' | 'body', value: string) {
    setFields((current) => ({ ...current, [key]: value }))
  }

  function toggleTag(tag: string) {
    const key = tagKey(tag)
    if (fields.tags.some((selected) => tagKey(selected) === key)) {
      setFields((current) => ({ ...current, tags: current.tags.filter((selected) => tagKey(selected) !== key) }))
      setTagError('')
      return
    }
    if (fields.tags.length >= 20) {
      setTagError('Choose at most 20 tags.')
      return
    }
    setFields((current) => ({ ...current, tags: [...current.tags, tag] }))
    setTagError('')
  }

  function addTag() {
    const tag = newTag.trim()
    if (!tag || tag.length > 50) {
      setTagError('Enter a tag of up to 50 characters.')
      return
    }
    if (fields.tags.some((selected) => tagKey(selected) === tagKey(tag))) {
      setTagError('That tag is already selected.')
      return
    }
    const existing = existingTags.find((option) => tagKey(option) === tagKey(tag))
    if (fields.tags.length >= 20) {
      setTagError('Choose at most 20 tags.')
      return
    }
    setFields((current) => ({ ...current, tags: [...current.tags, existing ?? tag] }))
    setNewTag('')
    setTagError('')
  }

  function insertImage(image: EditorImage) {
    const element = textarea.current
    const start = element?.selectionStart ?? fields.body.length
    const end = element?.selectionEnd ?? start
    const snippet = imageTag(image.name, fields.slug, image.kind)
    update('body', `${fields.body.slice(0, start)}${snippet}${fields.body.slice(end)}`)
    setError('')
  }

  async function upload(file: File | undefined, kind: ImageKind = imageKind): Promise<boolean> {
    if (!file) return false
    if (file.size > MAX_IMAGE_BYTES || !file.size) {
      setError('Choose an image no larger than 15 MB.')
      return false
    }
    const type = imageType(file.name)
    if (!validImageName(file.name) || !type || (file.type && `image/${type}` !== file.type)) {
      setError('Use a valid PNG, JPEG, WebP or SVG filename matching the image format.')
      return false
    }
    const existing = fields.images.find((image) => image.kind === kind &&
      image.name?.normalize('NFC').toLowerCase() === file.name.normalize('NFC').toLowerCase())
    if (existing && existing.name !== file.name) {
      setError('An image with this filename already exists. Choose a different filename.')
      return false
    }
    if (existing && !window.confirm(`Replace ${file.name}? Existing article references will use the new image.`)) return false
    if (!existing && fields.images.length >= 10) {
      setError('A post can have at most 10 images.')
      return false
    }
    setBusy(true)
    try {
      const buffer = await file.arrayBuffer()
      if (type === 'svg+xml') {
        try {
          validateSvg(new Uint8Array(buffer))
        } catch (err) {
          throw new Error(err instanceof Error ? `Invalid SVG: ${err.message}` : 'Invalid SVG.')
        }
      }
      const sha256 = await sha256Hex(buffer)
      const body = existing ? fields.body : insertUploadedImage(fields.body, file.name, fields.slug, kind)
      if (body.length > 100_000) throw new Error('The article is too long to insert the image tag. Shorten it and try again.')
      const previewUrl = URL.createObjectURL(file)
      if (existing?.previewUrl.startsWith('blob:')) URL.revokeObjectURL(existing.previewUrl)
      const image: EditorImage = { name: file.name, kind, previewUrl, contentType: `image/${type}`, size: file.size, sha256, blob: file }
      setFields((latest) => ({
        ...latest, body,
        images: existing ? latest.images.map((item) => item === existing ? image : item) : [...latest.images, image],
      }))
      setError('')
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the image.')
      return false
    } finally {
      setBusy(false)
    }
  }

  function removeImage(image: EditorImage) {
    const url = draftImageUrl(image.name, fields.slug, image.kind)
    if (fields.body.includes(url)) {
      setError(`Remove references to ${url} from the article before removing the image.`)
      return
    }
    if (!window.confirm('Remove this image from the draft?')) return
    if (image.previewUrl.startsWith('blob:')) URL.revokeObjectURL(image.previewUrl)
    setFields((current) => ({ ...current, images: current.images.filter((item) => item !== image) }))
    setError('')
  }

  async function preview() {
    setBusy(true)
    setError('')
    setStatus(null)
    try {
      if (timer.current !== null) window.clearTimeout(timer.current)
      await saveDraft(fields, number, savedFields, savedSha, published)
      const response = await fetch('/api/admin/blog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview', id: store.current.id, version: store.current.version }),
      })
      const result = await responseJson<{ number: number; sha: string; version: string; value: StoredDraft }>(response)
      store.current.version = result.version
      setNumber(result.number)
      setSavedFields(result.value.savedFields)
      setSavedSha(result.sha)
      const durable = JSON.stringify({ fields: serializeEditorFields(fields), number: result.number, savedFields: result.value.savedFields, savedSha: result.sha, published: false })
      store.current.last = durable
      setDurableSnapshot(durable)
      setSaveState('saved')
      try {
        const params = new URLSearchParams({ number: String(result.number), slug: fields.slug })
        const statusResponse = await fetch(`/api/admin/blog?${params}`, { cache: 'no-store' })
        setStatus(await responseJson<Status>(statusResponse))
      } catch (statusFailure) {
        setStatusError(statusFailure instanceof Error ? statusFailure.message : 'Could not check deployment.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create preview.')
      await refreshVersion()
    } finally {
      setBusy(false)
    }
  }

  async function refreshVersion() {
    try {
      const result = await storage<StoredDraftResult>({ action: 'read', id: store.current.id })
      const images = currentImages.map((image) => {
        const saved = store.current.images.find((item) => item.name === image.name && item.kind === image.kind && item.sha256 === image.sha256)
        return { name: image.name, kind: image.kind, key: saved?.key ?? null }
      })
      const unchanged = JSON.stringify(result.value) === JSON.stringify({
        fields: { ...textFields, images }, number, savedFields, savedSha, published,
      })
      if (!unchanged) {
        store.current.blocked = true
        setStorageError('The stored draft changed. Copy your changes before reopening it.')
      } else {
        store.current.version = result.version
      }
      setLockedAt(result.lockedAt)
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'Could not check the saved draft.')
    }
  }

  async function listCloudDrafts(next?: string) {
    setBusy(true)
    setError('')
    try {
      const result = await storage<{ drafts: CloudDraft[]; cursor: string | null }>({ action: 'list', ...(next ? { cursor: next } : {}) })
      setCloudDrafts((existing) => next ? [...(existing ?? []), ...result.drafts] : result.drafts)
      setCursor(result.cursor)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not list drafts.')
    } finally {
      setBusy(false)
    }
  }

  async function listDrafts() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/admin/blog?action=list', { cache: 'no-store' })
      setDrafts(await responseJson<RemoteDraft[]>(response))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not list drafts.')
    } finally {
      setBusy(false)
    }
  }

  async function prepareSwitch() {
    if (!hasContent) return true
    if (store.current.blocked) {
      if (!window.confirm('This draft could not be saved because it changed elsewhere. Continuing will discard the changes in this tab. Continue?')) return false
      await store.current.queue.catch(() => {})
      return true
    }
    if (lockedAt) return window.confirm('Leave this locked draft and continue? Check GitHub before recovering it later.')
    if (!window.confirm('Save the current draft before continuing?')) return false
    if (timer.current !== null) window.clearTimeout(timer.current)
    await saveDraft(fields, number, savedFields, savedSha, published)
    return true
  }

  async function applyStored(result: StoredDraftResult) {
    const stored = result.value.fields
    const metadata = storedImages(stored)
    const savedImages: SavedImage[] = []
    for (const image of metadata) {
      let blob: Blob
      let sha256: string
      if ('images' in stored) {
        const { url } = await storage<{ url: string }>({ action: 'presign-read-image', id: result.id, version: result.version, imageKey: image.key })
        const res = await fetch(url)
        if (!res.ok) throw new Error('Could not load draft image.')
        blob = await res.blob()
        sha256 = image.key.split('/').pop() ?? await sha256Hex(await blob.arrayBuffer())
      } else {
        const res = await fetch(result.image)
        blob = await res.blob()
        sha256 = await sha256Hex(await blob.arrayBuffer())
      }
      const type = image.name ? imageType(image.name) : 'png'
      savedImages.push({
        ...image,
        previewUrl: URL.createObjectURL(blob),
        contentType: blob.type || `image/${type ?? 'png'}`,
        size: blob.size,
        sha256,
        blob,
      })
    }
    const text = { title: stored.title, slug: stored.slug, date: stored.date, description: stored.description, tags: stored.tags, body: stored.body }
    const restored = {
      ...text,
      images: savedImages.map(({ name, kind, previewUrl, contentType, size, sha256, blob }) => ({
        name, kind, previewUrl, contentType, size, sha256, blob,
      })),
    }
    const normalizedFields = { ...text, images: metadata }
    const migratedSavedFields = 'images' in stored ? result.value.savedFields
      : result.value.savedFields === JSON.stringify(stored) ? JSON.stringify(normalizedFields) : ''
    const raw = JSON.stringify({ fields: serializeEditorFields(restored), number: result.value.number, savedFields: migratedSavedFields, savedSha: result.value.savedSha, published: result.value.published })
    Object.assign(store.current, { id: result.id, version: result.version, images: savedImages, last: 'images' in stored ? raw : '', blocked: false })
    setFields(restored)
    setNumber(result.value.number)
    setSavedFields(migratedSavedFields)
    setSavedSha(result.value.savedSha)
    setPublished(result.value.published)
    setDurableImages(savedImages)
    setDurableSnapshot(raw)
    setLockedAt(result.lockedAt)
    setSaveState('saved')
    setStorageError('')
    setStatus(null)
    setNewTag('')
    setTagError('')
  }

  async function openCloudDraft(id: string) {
    setBusy(true)
    setError('')
    try {
      if (!await prepareSwitch()) return
      await applyStored(await storage<StoredDraftResult>({ action: 'read', id }))
      setCloudDrafts(null)
      setDrafts(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open draft.')
    } finally {
      setBusy(false)
    }
  }

  async function openDraft(draft: RemoteDraft) {
    setBusy(true)
    setError('')
    try {
      if (!await prepareSwitch()) return
      const params = new URLSearchParams({ action: 'load', number: String(draft.number), slug: draft.slug })
      const result = await responseJson<LoadedDraft>(await fetch(`/api/admin/blog?${params}`, { cache: 'no-store' }))
      const images: EditorImage[] = []
      for (const image of result.images) {
        const imageParams = new URLSearchParams({
          action: 'load-image', number: String(result.number), slug: draft.slug, sha: result.sha,
          path: imagePath(image.name, draft.slug, image.kind),
        })
        const res = await fetch(`/api/admin/blog?${imageParams}`, { cache: 'no-store' })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status}).`)
        }
        const blob = await res.blob()
        const sha256 = await sha256Hex(await blob.arrayBuffer())
        const type = image.name ? imageType(image.name) : 'png'
        images.push({
          ...image,
          previewUrl: URL.createObjectURL(blob),
          contentType: blob.type || `image/${type ?? 'png'}`,
          size: blob.size,
          sha256,
          blob,
        })
      }
      const restored = { ...result.draft, images }
      Object.assign(store.current, { id: crypto.randomUUID(), version: null, images: [], last: '', blocked: false })
      setFields(restored)
      setNumber(result.number)
      setSavedFields('')
      setSavedSha(result.sha)
      setPublished(false)
      setDurableImages([])
      setDurableSnapshot('')
      setLockedAt(null)
      setStatus(null)
      setDrafts(null)
      setNewTag('')
      setTagError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open draft.')
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (!number || !status || status.state !== 'ready' || dirty || status.sha !== savedSha || lockedAt) return
    if (!window.confirm('Publish this post to main? This deploys the site and triggers subscriber notifications.')) return
    setBusy(true)
    setError('')
    try {
      if (timer.current !== null) window.clearTimeout(timer.current)
      await saveDraft(fields, number, savedFields, savedSha, published)
      const response = await fetch('/api/admin/blog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'publish', id: store.current.id, version: store.current.version }),
      })
      const result = await responseJson<{ version: string }>(response)
      store.current.version = result.version
      const durable = JSON.stringify({ fields: serializeEditorFields(fields), number, savedFields, savedSha, published: true })
      store.current.last = durable
      setDurableSnapshot(durable)
      setPublished(true)
      setSaveState('saved')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish.')
      await refreshVersion()
    } finally {
      setBusy(false)
    }
  }

  async function deleteDraft() {
    if (!store.current.version || !window.confirm('Delete this draft and discard any unsaved changes? Its GitHub pull request and branch will not be deleted. S3 retains earlier versions and images.')) return
    setBusy(true)
    setError('')
    try {
      if (timer.current !== null) window.clearTimeout(timer.current)
      await store.current.queue.catch(() => {})
      await storage({ action: 'delete', id: store.current.id, version: store.current.version })
      resetEditor()
      setCloudDrafts(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the draft.')
    } finally {
      setBusy(false)
    }
  }

  function resetEditor() {
    Object.assign(store.current, { id: crypto.randomUUID(), version: null, images: [], last: '', blocked: false, queue: Promise.resolve() })
    setFields(empty)
    setNumber(null)
    setSavedFields('')
    setSavedSha('')
    setPublished(false)
    setDurableImages([])
    setDurableSnapshot('')
    setLockedAt(null)
    setStatus(null)
    setStorageError('')
    setSaveState('idle')
    setNewTag('')
    setTagError('')
  }

  async function newDraft() {
    setBusy(true)
    setError('')
    try {
      if (!await prepareSwitch()) return
      resetEditor()
      setCloudDrafts(null)
      setDrafts(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the current draft.')
    } finally {
      setBusy(false)
    }
  }

  async function recoverLock() {
    if (!store.current.version || !window.confirm('Check GitHub first: the previous operation may have created or merged a pull request. Unlock this draft?')) return
    setBusy(true)
    try {
      await storage({ action: 'unlock', id: store.current.id, version: store.current.version })
      await applyStored(await storage<StoredDraftResult>({ action: 'read', id: store.current.id }))
      setError('Check the GitHub pull request and recover it from GitHub drafts if needed before retrying.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not recover draft.')
    } finally {
      setBusy(false)
    }
  }

  const previewImages = Object.fromEntries(fields.images.map((image) => [draftImageUrl(image.name, fields.slug, image.kind), image.previewUrl]))

  if (!loaded) return <p>Loading editor…</p>

  return (
    <div className="space-y-6">
      <p role="status" className="text-sm text-neutral-500">
        {lockedAt ? 'This draft is locked while a GitHub operation is being recovered.' :
          saveState === 'saving' ? 'Saving draft…' :
          saveState === 'error' ? 'Draft not saved.' :
          hasContent && currentSnapshot !== durableSnapshot ? 'Unsaved changes.' :
          saveState === 'saved' ? 'Draft saved.' : 'Drafts save automatically after you start writing.'}
      </p>
      {lockedAt && <div className="space-y-2"><p className="text-sm">Check GitHub before recovering. The lock can be removed 10 minutes after the operation began.</p><button type="button" className={button} disabled={busy} onClick={() => void recoverLock()}>Recover locked draft</button></div>}
      {storageError && <p role="alert" className="text-sm text-red-600">{storageError}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {statusError && <p role="alert" className="text-sm text-red-600">{statusError}</p>}
      {saveState === 'error' && !lockedAt && <button type="button" className={button} disabled={busy} onClick={() => void saveDraft(fields, number, savedFields, savedSha, published).catch(() => {})}>Retry save</button>}
      <section aria-label="Manage drafts" className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy || Boolean(lockedAt)} onClick={() => void newDraft()}>Start a new draft</button>
          <button type="button" className={button} disabled={busy} onClick={() => void listCloudDrafts()}>Find saved drafts</button>
          <button type="button" className={button} disabled={busy} onClick={() => void listDrafts()}>Find GitHub preview drafts</button>
        </div>
        {cloudDrafts && (
          <section aria-labelledby="saved-drafts-heading" className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-950">
            <div>
              <h2 id="saved-drafts-heading" className="text-sm font-semibold">Saved drafts</h2>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">Drafts saved to your storage, including published posts.</p>
            </div>
            {cloudDrafts.length === 0 && !cursor && <p className="text-sm text-neutral-500 dark:text-neutral-400">No saved drafts found.</p>}
            {cloudDrafts.length > 0 && <ul className="space-y-2">
              {cloudDrafts.map((draft) => (
                <li key={draft.id}>
                  <button type="button" className={draftCard} disabled={busy} onClick={() => void openCloudDraft(draft.id)}>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="break-words text-sm font-medium">{draft.title || 'Untitled draft'}</span>
                        {draft.published && <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">Published</span>}
                      </span>
                      <span className="mt-1 block text-xs text-neutral-500 dark:text-neutral-400">
                        Last saved <time dateTime={draft.updatedAt}>{new Date(draft.updatedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}</time>
                      </span>
                    </span>
                    <span aria-hidden="true" className="shrink-0 text-xs font-medium text-neutral-500 group-hover:text-neutral-900 dark:text-neutral-400 dark:group-hover:text-neutral-100">Open →</span>
                  </button>
                </li>
              ))}
            </ul>}
            {cursor && <button type="button" className={button} disabled={busy} onClick={() => void listCloudDrafts(cursor)}>Load more drafts</button>}
          </section>
        )}
        {drafts && (
          <section aria-labelledby="github-drafts-heading" className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-950">
            <div>
              <h2 id="github-drafts-heading" className="text-sm font-semibold">GitHub preview drafts</h2>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">Open pull requests created for blog previews.</p>
            </div>
            {drafts.length === 0 && <p className="text-sm text-neutral-500 dark:text-neutral-400">No open GitHub preview drafts found.</p>}
            {drafts.length > 0 && <ul className="space-y-2">
              {drafts.map((draft) => (
                <li key={draft.number}>
                  <button type="button" className={draftCard} disabled={busy} onClick={() => void openDraft(draft)}>
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-medium">{draft.title}</span>
                      <span className="mt-1 block break-words text-xs text-neutral-500 dark:text-neutral-400">{draft.slug} · PR #{draft.number}</span>
                    </span>
                    <span aria-hidden="true" className="shrink-0 text-xs font-medium text-neutral-500 group-hover:text-neutral-900 dark:text-neutral-400 dark:group-hover:text-neutral-100">Open →</span>
                  </button>
                </li>
              ))}
            </ul>}
          </section>
        )}
      </section>
      {store.current.version && !lockedAt && <button type="button" className={button} disabled={busy} onClick={() => void deleteDraft()}>Delete saved draft</button>}
      <fieldset disabled={busy || Boolean(lockedAt) || published} className="space-y-4">
        <label className="block text-sm">Title<input className={input} maxLength={200} value={fields.title} onChange={(e) => update('title', e.target.value)} /></label>
        <label className="block text-sm">Slug (cannot change after creating a Vercel preview)<input className={input} maxLength={64} value={fields.slug} disabled={number !== null} onChange={(e) => update('slug', e.target.value)} /></label>
        <label className="block text-sm">Publication date<input type="date" className={input} value={fields.date} onChange={(e) => update('date', e.target.value)} /></label>
        <label className="block text-sm">Description<textarea className={input} maxLength={500} value={fields.description} onChange={(e) => update('description', e.target.value)} /></label>
        <fieldset className="space-y-3">
          <legend className="text-sm">Tags</legend>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Choose existing tags or create a new one.</p>
          <div role="group" className="flex flex-wrap gap-2" aria-label="Available tags">
            {tagOptions(existingTags, fields.tags).map((tag) => {
              const selected = fields.tags.some((item) => tagKey(item) === tagKey(tag))
              return (
                <button
                  key={tagKey(tag)}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleTag(tag)}
                  className={`rounded-full border px-3 py-1.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500 ${selected
                    ? 'border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900'
                    : 'border-neutral-300 text-neutral-600 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-300'}`}
                >
                  {selected && <span aria-hidden="true" className="mr-1">✓</span>}{tag}
                </button>
              )
            })}
          </div>
          <div className="flex items-end gap-2">
            <label className="block min-w-0 flex-1 text-sm">New tag
              <input
                className={input}
                value={newTag}
                maxLength={50}
                onChange={(e) => { setNewTag(e.target.value); setTagError('') }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag() } }}
                placeholder="Add a tag"
              />
            </label>
            <button type="button" className={button} onClick={addTag}>Add</button>
          </div>
          {tagError && <p role="alert" className="text-sm text-red-600">{tagError}</p>}
        </fieldset>
        <div className="space-y-3">
          <CatCutout key={store.current.id} onAccept={(file) => upload(file, 'cat')} setBusy={setBusy} />
          <label className="block text-sm">Add image (PNG, JPEG, WebP or SVG; up to 15 MB each, 10 per post)
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg" className={input} onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              void upload(file)
            }} />
          </label>
          <label className="block text-sm">Image type
            <select className={input} value={imageKind} onChange={(e) => setImageKind(e.target.value === 'other' ? 'other' : 'cat')}>
              <option value="cat">Cat (/meow/blog/)</option>
              <option value="other">Other (/inserts/)</option>
            </select>
          </label>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Each image is added to the end of the article. Upload the same filename and type to replace it.</p>
          {fields.images.length > 0 && <ul className="space-y-2">
            {fields.images.map((image) => (
              <li key={`${image.kind}:${image.name ?? 'legacy'}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-700">
                <span className="min-w-0 break-all text-sm"><code>{draftImageUrl(image.name, fields.slug, image.kind)}</code></span>
                <span className="flex gap-2">
                  <button type="button" className={button} onClick={() => insertImage(image)}>Insert again</button>
                  <button type="button" className={button} onClick={() => removeImage(image)}>Remove</button>
                </span>
              </li>
            ))}
          </ul>}
        </div>
        <label className="block text-sm">Article (Markdown and static image tags)
          <textarea ref={textarea} className={`${input} font-mono`} rows={20} maxLength={100000} value={fields.body} onChange={(e) => update('body', e.target.value)} />
        </label>
      </fieldset>
      <section aria-label="Article preview" className="space-y-2">
        <h2 className="font-semibold">Writing preview</h2>
        {fields.body.trim() && renderError && <p role="alert" className="text-sm text-red-600">{renderError}</p>}
        <WritingPreview body={fields.body} images={previewImages} />
        <button type="button" className={button} disabled={busy || Boolean(lockedAt) || published} onClick={() => void preview()}>{number ? 'Update Vercel Preview' : 'Create Vercel Preview'}</button>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          {number ? 'Commits changes to the existing GitHub branch.' : 'Creates a GitHub branch and pull request without publishing the post.'}
        </p>
      </section>
      {number && (
        <section className="space-y-3">
          <h2 className="font-semibold">Vercel preview</h2>
          {dirty && <p className="text-sm">You have changes that are not in the deployed preview. Click Update Vercel Preview.</p>}
          {status && savedSha && status.sha !== savedSha && <p className="text-sm">The branch changed outside this editor. Update the preview before publishing.</p>}
          {status?.state === 'pending' && <p className="text-sm">Preparing preview. This may take a few minutes.</p>}
          {status?.state === 'failed' && <p className="text-sm text-red-600">The preview deployment failed. Check the pull request or Vercel.</p>}
          {status?.url && status.sha === savedSha && <a className="block text-sm underline" href={status.url} target="_blank" rel="noreferrer">Open deployed article</a>}
          <a className="block text-sm underline" href={`https://github.com/georgee99/george-blog/pull/${number}`} target="_blank" rel="noreferrer">View pull request</a>
          <button type="button" className={button} disabled={busy || Boolean(lockedAt) || published || dirty || status?.state !== 'ready' || status.sha !== savedSha} onClick={() => void publish()}>
            Publish
          </button>
        </section>
      )}
      {published && <p role="status">Published. The production deployment and subscriber workflow will run normally. This saved draft remains available until deleted.</p>}
    </div>
  )
}
