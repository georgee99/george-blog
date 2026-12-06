import type { BlogDraft } from './content'

export interface StoredDraft {
  fields: BlogDraft & { imageName: string | null; imageKey: string | null }
  number: number | null
  savedFields: string
  savedSha: string
  published: boolean
}

export interface StoredDraftResult {
  id: string
  value: StoredDraft
  image: string
  version: string
  lockedAt: string | null
}
