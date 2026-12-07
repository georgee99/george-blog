'use client'

import { useEffect, useState } from 'react'
import { validImageName } from '@/lib/blog-admin/image'

const input = 'mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100'
const button = 'rounded-md border border-neutral-300 px-4 py-2 text-sm hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700'

async function preparePhoto(file: File): Promise<Blob> {
  if (!file.size || file.size > 30 * 1024 * 1024) throw new Error('Choose a photo no larger than 30 MB.')
  const isHeic = /\.(heic|heif)$/i.test(file.name) || /^image\/hei[cf]$/i.test(file.type)
  if (!isHeic && !/\.(jpe?g|png|webp)$/i.test(file.name) && !/^image\/(jpeg|png|webp)$/i.test(file.type)) {
    throw new Error('Choose a HEIC, JPEG, PNG or WebP photo.')
  }
  const source = isHeic ? await (await import('heic-to/csp')).heicTo({ blob: file, type: 'image/jpeg', quality: 0.9 }) : file
  const url = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Could not read the photo dimensions.')
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Your browser could not prepare the photo.')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (!jpeg || jpeg.size > 3 * 1024 * 1024) throw new Error('Could not prepare a photo small enough to upload.')
    return jpeg
  } finally {
    URL.revokeObjectURL(url)
  }
}

export default function CatCutout({ onAccept, setBusy }: {
  onAccept: (file: File) => Promise<boolean>
  setBusy: (busy: boolean) => void
}) {
  const [photo, setPhoto] = useState<File | null>(null)
  const [result, setResult] = useState<Blob | null>(null)
  const [preview, setPreview] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [processing, setProcessing] = useState(false)

  useEffect(() => {
    if (!result) { setPreview(''); return }
    const url = URL.createObjectURL(result)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [result])

  async function generate() {
    if (!photo) return
    setError('')
    setProcessing(true)
    setBusy(true)
    try {
      const jpeg = await preparePhoto(photo)
      const response = await fetch('/api/admin/blog/cat-cutout', {
        method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg,
      })
      if (!response.ok) {
        const data = await response.json()
        throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`)
      }
      const blob = await response.blob()
      if (blob.type !== 'image/png' || !blob.size) throw new Error('The server did not return a PNG image.')
      setResult(blob)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process the photo.')
    } finally {
      setProcessing(false)
      setBusy(false)
    }
  }

  async function accept() {
    if (!result) return
    if (!validImageName(name) || !/\.png$/i.test(name)) {
      setError('Enter a valid filename ending in .png.')
      return
    }
    if (await onAccept(new File([result], name, { type: 'image/png' }))) {
      setPhoto(null)
      setResult(null)
      setName('')
      setError('')
    }
  }

  return (
    <section className="space-y-3 rounded-md border border-neutral-200 p-4 dark:border-neutral-700" aria-labelledby="cat-cutout-heading">
      <h3 id="cat-cutout-heading" className="font-semibold">Create a cat cutout</h3>
      <p className="text-xs text-neutral-500 dark:text-neutral-400">Choose a HEIC, JPEG, PNG or WebP photo (up to 30 MB). Processing sends it to OpenAI and incurs API charges. AI may change the cat; review the result before adding it.</p>
      <label className="block text-sm">Cat photo
        <input type="file" accept="image/heic,image/heif,image/jpeg,image/png,image/webp,.heic,.heif" className={input} onChange={(event) => {
          const file = event.target.files?.[0] ?? null
          event.target.value = ''
          setPhoto(file)
          setResult(null)
          setName(file ? `${file.name.replace(/\.[^.]+$/, '')}.png` : '')
          setError('')
        }} />
      </label>
      {photo && <p className="break-all text-sm">Selected: {photo.name}</p>}
      <button type="button" className={button} disabled={!photo || processing} onClick={() => void generate()}>
        {processing ? 'Creating cutout…' : result ? 'Generate another cutout' : 'Remove background with OpenAI'}
      </button>
      {processing && <p role="status" className="text-sm">Processing may take a few minutes.</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {result && preview && <div className="space-y-3">
        <p className="text-sm">Review the generated image before adding it to the draft.</p>
        {/* The checkerboard makes transparent areas visible. */}
        <div className="inline-block max-w-full bg-[conic-gradient(#ddd_25%,#fff_0_50%,#ddd_0_75%,#fff_0)] bg-[length:20px_20px]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview} alt="Generated cat cutout for review" className="max-h-96 max-w-full" />
        </div>
        <label className="block text-sm">Cat PNG filename
          <input className={input} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => void accept()}>Add cat image to draft</button>
          <button type="button" className={button} onClick={() => { setResult(null); setError('') }}>Discard cutout</button>
        </div>
      </div>}
    </section>
  )
}
