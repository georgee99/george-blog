import { compile } from '@mdx-js/mdx'
import matter from 'gray-matter'
import remarkGfm from 'remark-gfm'

export interface BlogDraft {
  title: string
  slug: string
  date: string
  description: string
  tags: string[]
  body: string
}

interface MdxNode {
  type: string
  name?: string | null
  url?: string
  attributes?: Array<{ type: string; name?: string; value?: unknown }>
  children?: MdxNode[]
}

function restrictMdx(requiredImagePaths: string[] = []) {
  return () => (tree: MdxNode) => {
    const foundImages = new Set<string>()
    function visit(node: MdxNode) {
      if (node.type === 'mdxjsEsm' || node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') {
        throw new Error('JavaScript expressions and imports are not supported in the editor.')
      }
      if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
        const allowed = new Set(['src', 'alt', 'width', 'height', 'className', 'loading'])
        if (node.name !== 'img' || node.children?.length ||
            node.attributes?.some((attribute) => attribute.type !== 'mdxJsxAttribute' ||
              !attribute.name || !allowed.has(attribute.name) || typeof attribute.value !== 'string')) {
          throw new Error('Only static <img> tags are supported in the editor; use Markdown for other content.')
        }
        const src = node.attributes?.find((attribute) => attribute.name === 'src')?.value
        if (typeof src === 'string') foundImages.add(src)
      }
      if (node.type === 'image' && node.url) foundImages.add(node.url)
      node.children?.forEach(visit)
    }
    visit(tree)
    const missing = requiredImagePaths.find((path) => !foundImages.has(path))
    if (missing) throw new Error(`Insert the uploaded image ${missing} into the article before creating a preview.`)
  }
}

export async function validateBody(body: string, requiredImagePaths: string | string[] = []) {
  if (!body.trim() || body.length > 100_000) throw new Error('Article text is required and must be at most 100,000 characters.')
  await compile(body, { remarkPlugins: [remarkGfm, restrictMdx(typeof requiredImagePaths === 'string' ? [requiredImagePaths] : requiredImagePaths)] })
}

export function validateDraft(input: unknown): BlogDraft {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid draft.')
  const data = input as Record<string, unknown>
  const { title, slug, date, description, tags, body } = data
  if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new Error('Title is required (maximum 200 characters).')
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 64) {
    throw new Error('Slug must contain lowercase letters, numbers and single hyphens (maximum 64 characters).')
  }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Enter a valid publication date.')
  }
  if (typeof description !== 'string' || !description.trim() || description.length > 500) throw new Error('Description is required (maximum 500 characters).')
  if (!Array.isArray(tags) || tags.length > 20 || tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag.length > 50)) {
    throw new Error('Tags must be non-empty and at most 50 characters each (maximum 20).')
  }
  if (typeof body !== 'string') throw new Error('Article text is required.')
  return { title: title.trim(), slug, date, description: description.trim(), tags: tags.map((tag: string) => tag.trim()), body }
}

export function postSource(draft: BlogDraft) {
  return matter.stringify(draft.body, {
    title: draft.title,
    date: draft.date,
    description: draft.description,
    published: true,
    tags: draft.tags,
  })
}
