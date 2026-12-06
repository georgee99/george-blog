'use server'

import { getAdminSession } from '@/lib/admin-auth'
import { validateBody } from '@/lib/blog-admin/content'

export async function validateBlogPreview(body: string): Promise<{ error?: string }> {
  if (!await getAdminSession()) return { error: 'You are not authorized to preview this draft.' }
  try {
    if (typeof body !== 'string') throw new Error('Invalid article text.')
    await validateBody(body)
    return {}
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not render article.' }
  }
}
