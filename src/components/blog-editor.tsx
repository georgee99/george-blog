'use client'

import { useEffect, useRef, useState } from 'react'
import { validateBlogPreview } from '@/app/admin/blog/actions'
import WritingPreview from '@/components/writing-preview'
import { tagKey, tagOptions } from '@/lib/blog-admin/tags'
import { imageType, imageUrl as draftImageUrl, validImageName } from '@/lib/blog-admin/image'
import type { StoredDraft, StoredDraftResult } from '@/lib/blog-admin/drafts'

interface Fields {
  title: string
  slug: string
  date: string
  description: string
  tags: string[]
  body: string
  image: string
  imageName: string | null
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
  image: string
  imageName: string | null
  sha: string
  number: number
}

const empty: Fields = { title: '', slug: '', date: '', description: '', tags: [], body: '', image: '', imageName: null }
const input = 'mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100'
const button = 'rounded-md border border-neutral-300 px-4 py-2 text-sm hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700'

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
  const [imageKey, setImageKey] = useState<string | null>(null)
  const [durableImage, setDurableImage] = useState('')
  const [lockedAt, setLockedAt] = useState<string | null>(null)
  const [newTag, setNewTag] = useState('')
  const [tagError, setTagError] = useState('')
  const textarea = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<number | null>(null)
  const store = useRef<{ id: string; version: string | null; image: string; imageKey: string | null; last: string; blocked: boolean; queue: Promise<void> }>({
    id: '', version: null, image: '', imageKey: null, last: '', blocked: false, queue: Promise.resolve(),
  })
  const { image: currentImage, ...textFields } = fields
  const snapshot = JSON.stringify({ ...textFields, imageKey })
  const dirty = currentImage !== durableImage || snapshot !== savedFields
  const currentSnapshot = JSON.stringify({ fields, number, savedFields, savedSha, published })
  const hasContent = Boolean(fields.title || fields.slug || fields.date || fields.description || fields.tags.length || fields.body || fields.image || number)

  useEffect(() => {
    store.current.id = crypto.randomUUID()
    setLoaded(true)
  }, [])

  async function saveDraft(values: Fields, pr: number | null, previewFields: string, sha: string, isPublished: boolean) {
    const state = store.current
    const raw = JSON.stringify({ fields: values, number: pr, savedFields: previewFields, savedSha: sha, published: isPublished })
    const operation = state.queue.catch(() => {}).then(async () => {
      if (state.blocked) throw new Error('This draft changed elsewhere. Copy your changes before reopening it.')
      if (raw === state.last && state.version) return
      setSaveState('saving')
      if (values.image !== state.image) {
        state.imageKey = values.image ? (await storage<{ imageKey: string }>({ action: 'image', id: state.id, image: values.image })).imageKey : null
        state.image = values.image
        setImageKey(state.imageKey)
        setDurableImage(state.image)
      }
      const storedFields = {
        title: values.title, slug: values.slug, date: values.date, description: values.description,
        tags: values.tags, body: values.body, imageName: values.imageName, imageKey: state.imageKey,
      }
      const value: StoredDraft = { fields: storedFields, number: pr, savedFields: previewFields, savedSha: sha, published: isPublished }
      try {
        const result = await storage<{ version: string }>({ action: 'save', id: state.id, version: state.version, value })
        state.version = result.version
      } catch (error) {
        if (error instanceof Error && error.message.includes('changed elsewhere')) state.blocked = true
        throw error
      }
      const durable = JSON.stringify({ fields: values, number: pr, savedFields: previewFields, savedSha: sha, published: isPublished })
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

  function update(key: Exclude<keyof Fields, 'tags'>, value: string) {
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

  function insertImage() {
    if (!fields.image || (!fields.imageName && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fields.slug))) {
      setError('Upload an image before inserting it.')
      return
    }
    const element = textarea.current
    const start = element?.selectionStart ?? fields.body.length
    const end = element?.selectionEnd ?? start
    const snippet = `<img src="${draftImageUrl(fields.imageName, fields.slug)}" alt="Cat" />`
    update('body', `${fields.body.slice(0, start)}${snippet}${fields.body.slice(end)}`)
    setError('')
  }

  async function upload(file: File | undefined) {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setError('Choose a PNG, JPEG or WebP image no larger than 2 MB.')
      return
    }
    if (!validImageName(file.name) || `image/${imageType(file.name)}` !== file.type) {
      setError('Use a valid filename whose extension matches the PNG, JPEG or WebP image.')
      return
    }
    const currentName = fields.imageName ?? `blog-${fields.slug}.png`
    if (number !== null && file.name !== currentName) {
      setError(`The filename cannot change after creating a preview. Choose ${currentName}.`)
      return
    }
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read the image.'))
        reader.onerror = () => reject(new Error('Could not read the image.'))
        reader.readAsDataURL(file)
      })
      setFields((current) => ({ ...current, image: data, imageName: number !== null ? current.imageName : file.name }))
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the image.')
    }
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
      const durable = JSON.stringify({ fields, number: result.number, savedFields: result.value.savedFields, savedSha: result.sha, published: false })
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
      const unchanged = JSON.stringify(result.value) === JSON.stringify({
        fields: { ...textFields, imageKey: store.current.imageKey }, number, savedFields, savedSha, published,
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

  function applyStored(result: StoredDraftResult) {
    const { imageKey: key, ...text } = result.value.fields
    const restored = { ...text, image: result.image }
    const raw = JSON.stringify({ fields: restored, number: result.value.number, savedFields: result.value.savedFields, savedSha: result.value.savedSha, published: result.value.published })
    Object.assign(store.current, { id: result.id, version: result.version, image: result.image, imageKey: key, last: raw, blocked: false })
    setFields(restored)
    setNumber(result.value.number)
    setSavedFields(result.value.savedFields)
    setSavedSha(result.value.savedSha)
    setPublished(result.value.published)
    setImageKey(key)
    setDurableImage(result.image)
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
      applyStored(await storage<StoredDraftResult>({ action: 'read', id }))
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
      const restored = { ...result.draft, image: result.image, imageName: result.imageName }
      Object.assign(store.current, { id: crypto.randomUUID(), version: null, image: '', imageKey: null, last: '', blocked: false })
      setFields(restored)
      setNumber(result.number)
      setSavedFields('')
      setSavedSha(result.sha)
      setPublished(false)
      setImageKey(null)
      setDurableImage('')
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
      const durable = JSON.stringify({ fields, number, savedFields, savedSha, published: true })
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
    Object.assign(store.current, { id: crypto.randomUUID(), version: null, image: '', imageKey: null, last: '', blocked: false, queue: Promise.resolve() })
    setFields(empty)
    setNumber(null)
    setSavedFields('')
    setSavedSha('')
    setPublished(false)
    setImageKey(null)
    setDurableImage('')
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
      applyStored(await storage<StoredDraftResult>({ action: 'read', id: store.current.id }))
      setError('Check the GitHub pull request and recover it from GitHub drafts if needed before retrying.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not recover draft.')
    } finally {
      setBusy(false)
    }
  }

  const imageUrl = draftImageUrl(fields.imageName, fields.slug)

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
      {published && <p role="status">Published. The production deployment and subscriber workflow will run normally. This saved draft remains available until deleted.</p>}
      {lockedAt && <div className="space-y-2"><p className="text-sm">Check GitHub before recovering. The lock can be removed 10 minutes after the operation began.</p><button type="button" className={button} disabled={busy} onClick={() => void recoverLock()}>Recover locked draft</button></div>}
      {storageError && <p role="alert" className="text-sm text-red-600">{storageError}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {statusError && <p role="alert" className="text-sm text-red-600">{statusError}</p>}
      {saveState === 'error' && !lockedAt && <button type="button" className={button} disabled={busy} onClick={() => void saveDraft(fields, number, savedFields, savedSha, published).catch(() => {})}>Retry save</button>}
      <section className="space-y-2">
        <button type="button" className={button} disabled={busy || Boolean(lockedAt)} onClick={() => void newDraft()}>Start a new draft</button>
        <button type="button" className={button} disabled={busy} onClick={() => void listCloudDrafts()}>Find saved drafts</button>
        {cloudDrafts && cloudDrafts.length === 0 && !cursor && <p className="text-sm">No saved drafts found.</p>}
        {cloudDrafts && cloudDrafts.length > 0 && <ul className="space-y-2">
          {cloudDrafts.map((draft) => <li key={draft.id}><button type="button" className="text-sm underline" disabled={busy} onClick={() => void openCloudDraft(draft.id)}>{draft.title || 'Untitled draft'}{draft.published ? ' (published)' : ''}</button></li>)}
        </ul>}
        {cursor && <button type="button" className={button} disabled={busy} onClick={() => void listCloudDrafts(cursor)}>Load more drafts</button>}
        <button type="button" className={button} disabled={busy} onClick={() => void listDrafts()}>Find GitHub preview drafts</button>
        {drafts && drafts.length === 0 && <p className="text-sm">No open GitHub preview drafts found.</p>}
        {drafts && drafts.length > 0 && (
          <ul className="space-y-2">
            {drafts.map((draft) => (
              <li key={draft.number}>
                <button type="button" className="text-sm underline" disabled={busy} onClick={() => void openDraft(draft)}>{draft.title}</button>
              </li>
            ))}
          </ul>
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
        <label className="block text-sm">Cat image (PNG, JPEG or WebP; up to 2 MB)
          <input type="file" accept="image/png,image/jpeg,image/webp" className={input} onChange={(e) => void upload(e.target.files?.[0])} />
        </label>
        {fields.image && <p className="text-sm">Image selected; it will be saved as <code>{imageUrl}</code>.</p>}
        <button type="button" className={button} onClick={insertImage}>Insert cat image</button>
        <label className="block text-sm">Article (Markdown and static image tags)
          <textarea ref={textarea} className={`${input} font-mono`} rows={20} maxLength={100000} value={fields.body} onChange={(e) => update('body', e.target.value)} />
        </label>
      </fieldset>
      <section aria-label="Article preview" className="space-y-2">
        <h2 className="font-semibold">Writing preview</h2>
        {fields.body.trim() && renderError && <p role="alert" className="text-sm text-red-600">{renderError}</p>}
        <WritingPreview body={fields.body} imageUrl={imageUrl} image={fields.image} />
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
    </div>
  )
}
