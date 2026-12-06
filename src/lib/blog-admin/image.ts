export function imageType(name: string): 'png' | 'jpeg' | 'webp' | null {
  if (/\.png$/i.test(name)) return 'png'
  if (/\.jpe?g$/i.test(name)) return 'jpeg'
  if (/\.webp$/i.test(name)) return 'webp'
  return null
}

export function validImageName(name: unknown): name is string {
  if (typeof name !== 'string' || !name || new TextEncoder().encode(name).length > 200 ||
      /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || !imageType(name)) return false
  try { encodeURIComponent(name); return true } catch { return false }
}

export function imagePath(name: string | null, slug: string): string {
  if (name === null) return `public/meow/blog-${slug}.png`
  if (!validImageName(name)) throw new Error('Invalid image filename.')
  return `public/meow/blog/${name}`
}

export function imageUrl(name: string | null, slug: string): string {
  return name === null ? `/meow/blog-${slug}.png` : `/meow/blog/${encodeURIComponent(name)}`
}

export function oraclePath(name: string | null): string | null {
  return name && /^[MS].*\.png$/i.test(name) ? `public/meow/oracle/${name.slice(0, -4)}.webp` : null
}
