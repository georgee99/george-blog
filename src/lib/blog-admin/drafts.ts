import type { BlogDraft } from './content'
import type { ImageKind } from './image'

export interface StoredImage {
  name: string | null
  kind: ImageKind
  key: string
}

export type StoredFields = BlogDraft & (
  | { imageName: string | null; imageKey: string | null }
  | { images: StoredImage[] }
)

export interface StoredDraft {
  fields: StoredFields
  number: number | null
  savedFields: string
  savedSha: string
  published: boolean
}

export function storedImages(fields: StoredFields): StoredImage[] {
  if ('images' in fields) return fields.images
  return fields.imageKey ? [{ name: fields.imageName, kind: 'cat', key: fields.imageKey }] : []
}

export interface StoredDraftResult {
  id: string
  value: StoredDraft
  image: string
  version: string
  lockedAt: string | null
}
