export type ImageKind = 'cat' | 'other'

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024

export function imageType(name: string): 'png' | 'jpeg' | 'webp' | 'svg+xml' | null {
  if (/\.png$/i.test(name)) return 'png'
  if (/\.jpe?g$/i.test(name)) return 'jpeg'
  if (/\.webp$/i.test(name)) return 'webp'
  if (/\.svg$/i.test(name)) return 'svg+xml'
  return null
}

export function validImageName(name: unknown): name is string {
  if (typeof name !== 'string' || !name || new TextEncoder().encode(name).length > 200 ||
      /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || !imageType(name)) return false
  try { encodeURIComponent(name); return true } catch { return false }
}

export function imagePath(name: string | null, slug: string, kind: ImageKind = 'cat'): string {
  if (name === null) {
    if (kind !== 'cat') throw new Error('Invalid image filename.')
    return `public/meow/blog-${slug}.png`
  }
  if (!validImageName(name)) throw new Error('Invalid image filename.')
  return `public/${kind === 'cat' ? 'meow/blog' : 'inserts'}/${name}`
}

export function imageUrl(name: string | null, slug: string, kind: ImageKind = 'cat'): string {
  return name === null ? `/meow/blog-${slug}.png` : `/${kind === 'cat' ? 'meow/blog' : 'inserts'}/${encodeURIComponent(name)}`
}

export function imageTag(name: string | null, slug: string, kind: ImageKind = 'cat'): string {
  const alt = (name ?? `blog-${slug}.png`).replace(/&/g, '&amp;')
  return `<img src="${imageUrl(name, slug, kind)}" alt="${alt}" className="mx-auto block w-120 max-w-full h-auto" />`
}

export function insertUploadedImage(body: string, name: string | null, slug: string, kind: ImageKind): string {
  return `${body}${body ? '\n\n' : ''}${imageTag(name, slug, kind)}`
}

export function oraclePath(name: string | null, kind: ImageKind = 'cat'): string | null {
  return kind === 'cat' && name && /^[MS].*\.png$/i.test(name) ? `public/meow/oracle/${name.slice(0, -4)}.webp` : null
}
