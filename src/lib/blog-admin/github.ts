import { createSign, randomUUID } from 'node:crypto'
import matter from 'gray-matter'
import { postSource, validateDraft, type BlogDraft } from './content'
import { imagePath, imageType, MAX_IMAGE_BYTES, oraclePath, validImageName, type ImageKind } from './image'

const repo = '/repos/georgee99/george-blog'
const branchPrefix = 'blog-admin/'

interface PullRequest {
  number: number
  state: string
  merged: boolean
  html_url: string
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; repo: { full_name: string } | null }
}

interface Deployment {
  id: number
  sha: string
  environment: string
  creator: { login: string } | null
  performed_via_github_app: { slug: string } | null
}

interface DeploymentStatus {
  state: string
  environment_url: string
}

export interface PreviewImage {
  name: string | null
  kind: ImageKind
  image: Buffer
  optimized: Buffer | null
}

export class GithubError extends Error {
  constructor(message: string, public status = 502) {
    super(message)
  }
}

function appJwt() {
  const id = process.env.GITHUB_APP_ID?.trim()
  const key = process.env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, '\n')
  if (!id || !key || !process.env.GITHUB_APP_INSTALLATION_ID?.trim()) {
    throw new GithubError('GitHub App credentials are not configured.', 503)
  }
  const now = Math.floor(Date.now() / 1000)
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const message = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: id })}`
  const sign = createSign('RSA-SHA256')
  sign.update(message)
  return `${message}.${sign.sign(key, 'base64url')}`
}

async function github<T>(path: string, token: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'george-blog-admin',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new GithubError(`GitHub request failed (${response.status}). Check the app permissions, branch protection, and GitHub for details.`, response.status === 404 ? 404 : 502)
  }
  return await response.json() as T
}

export async function installationToken() {
  const id = process.env.GITHUB_APP_INSTALLATION_ID?.trim()
  const jwt = appJwt()
  const result = await github<{ token: string }>(`/app/installations/${encodeURIComponent(id!)}/access_tokens`, jwt, 'POST', {})
  return result.token
}

async function assertAbsentOnMain(token: string, path: string) {
  const slash = path.lastIndexOf('/')
  const directory = path.slice(0, slash)
  const name = path.slice(slash + 1)
  try {
    const entries = await github<Array<{ name: string }>>(`${repo}/contents/${encodePath(directory)}?ref=main`, token)
    if (!Array.isArray(entries) || entries.length >= 1000) throw new GithubError(`Cannot safely check filenames in ${directory}.`, 409)
    if (entries.some((entry) => entry.name.normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase())) {
      throw new GithubError(`The file ${path} already exists on main. Choose a different filename.`, 409)
    }
  } catch (error) {
    if (error instanceof GithubError && error.status === 404) return
    throw error
  }
}

function encodePath(path: string) {
  return path.split('/').map(encodeURIComponent).join('/')
}

async function getDraftPull(token: string, number: number, slug: string) {
  if (!Number.isSafeInteger(number) || number < 1) throw new GithubError('Invalid draft pull request.', 400)
  const pr = await github<PullRequest>(`${repo}/pulls/${number}`, token)
  const expectedPrefix = `${branchPrefix}${slug}-`
  if (pr.state !== 'open' || pr.merged || !pr.head.ref.startsWith(expectedPrefix) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(pr.head.ref.slice(expectedPrefix.length)) ||
      pr.head.repo?.full_name !== 'georgee99/george-blog' ||
      pr.base.ref !== 'main' || pr.base.repo?.full_name !== 'georgee99/george-blog') {
    throw new GithubError('This is not an open blog draft pull request.', 409)
  }
  const files = await github<Array<{ filename: string; status: string }>>(`${repo}/pulls/${number}/files?per_page=100`, token)
  const images: Array<{ path: string; name: string | null; kind: ImageKind; optimized: string | null }> = []
  for (const file of files) {
    let name: string | null
    let kind: ImageKind
    if (file.filename === imagePath(null, slug)) { name = null; kind = 'cat' }
    else if (file.filename.startsWith('public/meow/blog/')) { name = file.filename.slice('public/meow/blog/'.length); kind = 'cat' }
    else if (file.filename.startsWith('public/inserts/')) { name = file.filename.slice('public/inserts/'.length); kind = 'other' }
    else continue
    if (name !== null && !validImageName(name)) continue
    images.push({ path: file.filename, name, kind, optimized: oraclePath(name, kind) })
  }
  if (!images.length || images.length > 10 || !images.some((image) => image.kind === 'cat')) {
    throw new GithubError('The draft must add up to 10 valid images, including a cat image.', 409)
  }
  const expected = new Set([`content/posts/${slug}.mdx`, ...images.flatMap((image) => [image.path, ...(image.optimized ? [image.optimized] : [])])])
  const normalized = new Set([...expected].map((path) => path.normalize('NFC').toLowerCase()))
  if (normalized.size !== expected.size || files.length !== expected.size || files.some((file) => file.status !== 'added' || !expected.has(file.filename))) {
    throw new GithubError('The draft must add exactly its post, images and required oracle assets; review the pull request on GitHub.', 409)
  }
  return { pr, images }
}

export async function savePreview(token: string, draft: BlogDraft, images: PreviewImage[], number?: number, expectedSha?: string, beforeWrite?: () => void) {
  const postPath = `content/posts/${draft.slug}.mdx`
  if (!images.length || images.length > 10 || !images.some((image) => image.kind === 'cat')) throw new GithubError('Upload up to 10 images, including a cat image.', 400)
  const paths = images.map((image) => ({ ...image, path: imagePath(image.name, draft.slug, image.kind), oracle: oraclePath(image.name, image.kind) }))
  const unique = new Set<string>()
  for (const image of paths) {
    if (Boolean(image.oracle) !== Boolean(image.optimized)) throw new GithubError('The oracle image is missing or unexpected.', 400)
    for (const path of [image.path, ...(image.oracle ? [image.oracle] : [])]) {
      const key = path.normalize('NFC').toLowerCase()
      if (unique.has(key)) throw new GithubError('Duplicate image filename.', 400)
      unique.add(key)
    }
  }
  await Promise.all([postPath, ...paths.flatMap((image) => [image.path, ...(image.oracle ? [image.oracle] : [])])].map((path) => assertAbsentOnMain(token, path)))
  const existing = number ? await getDraftPull(token, number, draft.slug) : null
  const pr = existing?.pr
  if (pr && expectedSha && pr.head.sha !== expectedSha) {
    throw new GithubError('The branch changed outside this editor. Recover the pull request before updating it.', 409)
  }
  const branch = pr?.head.ref ?? `${branchPrefix}${draft.slug}-${randomUUID()}`
  const parent = pr?.head.sha ?? (await github<{ object: { sha: string } }>(`${repo}/git/ref/heads/main`, token)).object.sha
  const commit = await github<{ tree: { sha: string } }>(`${repo}/git/commits/${parent}`, token)
  beforeWrite?.()
  const entries = await Promise.all(paths.map(async (image) => {
    const blob = await github<{ sha: string }>(`${repo}/git/blobs`, token, 'POST', { content: image.image.toString('base64'), encoding: 'base64' })
    const oracleBlob = image.optimized ? await github<{ sha: string }>(`${repo}/git/blobs`, token, 'POST', { content: image.optimized.toString('base64'), encoding: 'base64' }) : null
    return [
      { path: image.path, mode: '100644', type: 'blob', sha: blob.sha },
      ...(image.oracle && oracleBlob ? [{ path: image.oracle, mode: '100644', type: 'blob', sha: oracleBlob.sha }] : []),
    ]
  }))
  const currentPaths = new Set(paths.flatMap((image) => [image.path, ...(image.oracle ? [image.oracle] : [])]))
  const removed = existing?.images.flatMap((image) => [image.path, ...(image.optimized ? [image.optimized] : [])])
    .filter((path) => !currentPaths.has(path)).map((path) => ({ path, mode: '100644', type: 'blob', sha: null })) ?? []
  const tree = await github<{ sha: string }>(`${repo}/git/trees`, token, 'POST', {
    base_tree: commit.tree.sha,
    tree: [
      { path: postPath, mode: '100644', type: 'blob', content: postSource(draft) },
      ...entries.flat(),
      ...removed,
    ],
  })
  const next = await github<{ sha: string }>(`${repo}/git/commits`, token, 'POST', {
    message: `${pr ? 'Update' : 'Add'} blog post: ${draft.title}`, tree: tree.sha, parents: [parent],
  })
  if (pr) {
    await github(`${repo}/git/refs/heads/${branch}`, token, 'PATCH', { sha: next.sha, force: false })
    return { number: pr.number, branch, sha: next.sha, pullUrl: pr.html_url }
  }
  await github(`${repo}/git/refs`, token, 'POST', { ref: `refs/heads/${branch}`, sha: next.sha })
  try {
    const created = await github<PullRequest>(`${repo}/pulls`, token, 'POST', {
      title: `Blog: ${draft.title}`, head: branch, base: 'main', body: 'Created from the blog admin editor.',
    })
    return { number: created.number, branch, sha: next.sha, pullUrl: created.html_url }
  } catch (error) {
    throw new GithubError(`Branch ${branch} was created, but the pull request could not be opened. Check GitHub before retrying. ${error instanceof Error ? error.message : ''}`)
  }
}

export async function listDrafts(token: string) {
  const drafts: Array<{ number: number; title: string; slug: string; pullUrl: string }> = []
  for (let page = 1; page <= 10; page++) {
    const pulls = await github<Array<PullRequest & { title: string }>>(`${repo}/pulls?state=open&per_page=100&page=${page}`, token)
    for (const pr of pulls) {
      const match = /^blog-admin\/([a-z0-9]+(?:-[a-z0-9]+)*)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.exec(pr.head.ref)
      if (match && pr.head.repo?.full_name === 'georgee99/george-blog' && pr.base.ref === 'main' &&
          pr.base.repo?.full_name === 'georgee99/george-blog') {
        drafts.push({ number: pr.number, title: pr.title, slug: match[1], pullUrl: pr.html_url })
      }
    }
    if (pulls.length < 100) return drafts
  }
  throw new GithubError('There are too many open pull requests to list drafts.')
}

async function readFile(token: string, path: string, ref: string) {
  const info = await github<{ sha: string }>(`${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, token)
  const blob = await github<{ encoding: string; content: string; size: number }>(`${repo}/git/blobs/${info.sha}`, token)
  if (blob.encoding !== 'base64' || blob.size > MAX_IMAGE_BYTES) {
    throw new GithubError('A draft file is too large or could not be decoded.')
  }
  return Buffer.from(blob.content, 'base64')
}

export async function loadDraft(token: string, number: number, slug: string) {
  const { pr, images } = await getDraftPull(token, number, slug)
  const source = await readFile(token, `content/posts/${slug}.mdx`, pr.head.sha)
  const parsed = matter(source.toString('utf8'))
  const rawDate: unknown = parsed.data.date
  const date = rawDate instanceof Date && !Number.isNaN(rawDate.valueOf())
    ? rawDate.toISOString().slice(0, 10)
    : rawDate
  const draft = validateDraft({ ...parsed.data, date, slug, body: parsed.content.trimStart() })
  return { draft, images: images.map(({ name, kind }) => ({ name, kind })), sha: pr.head.sha, number: pr.number }
}

export async function loadDraftImage(token: string, number: number, slug: string, sha: string, path: string) {
  const { pr, images } = await getDraftPull(token, number, slug)
  if (pr.head.sha !== sha) throw new GithubError('The branch changed. Reopen the preview draft.', 409)
  const image = images.find((item) => item.path === path)
  if (!image) throw new GithubError('Draft image not found.', 404)
  const content = await readFile(token, image.path, sha)
  return { image: `data:image/${image.name ? imageType(image.name) : 'png'};base64,${content.toString('base64')}` }
}

export async function previewStatus(token: string, number: number, slug: string) {
  const { pr } = await getDraftPull(token, number, slug)
  const deployments = await github<Deployment[]>(`${repo}/deployments?sha=${pr.head.sha}&per_page=100`, token)
  const deployment = deployments.find((item) => item.sha === pr.head.sha &&
    item.environment.toLowerCase() !== 'production' &&
    (item.performed_via_github_app?.slug === 'vercel' || item.creator?.login === 'vercel[bot]'))
  if (!deployment) return { state: 'pending', sha: pr.head.sha, pullUrl: pr.html_url, url: null }
  const statuses = await github<DeploymentStatus[]>(`${repo}/deployments/${deployment.id}/statuses?per_page=100`, token)
  const status = statuses[0]
  if (!status || ['pending', 'queued', 'in_progress'].includes(status.state)) {
    return { state: 'pending', sha: pr.head.sha, pullUrl: pr.html_url, url: null }
  }
  if (status.state !== 'success') return { state: 'failed', sha: pr.head.sha, pullUrl: pr.html_url, url: null }
  let url: URL
  try {
    url = new URL(status.environment_url)
  } catch {
    throw new GithubError('The deployment succeeded but GitHub did not provide a valid preview URL.')
  }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.vercel.app') || url.username || url.password) {
    throw new GithubError('The deployment returned an unexpected preview URL.')
  }
  return { state: 'ready', sha: pr.head.sha, pullUrl: pr.html_url, url: new URL(`/blog/${slug}`, url).toString() }
}

export async function publishDraft(token: string, number: number, slug: string, expectedSha: string, beforeMerge?: () => void) {
  const status = await previewStatus(token, number, slug)
  if (status.state !== 'ready' || status.sha !== expectedSha) {
    throw new GithubError('The latest draft must have a ready preview before publishing.', 409)
  }
  const { pr, images } = await getDraftPull(token, number, slug)
  if (pr.head.sha !== expectedSha) throw new GithubError('The branch changed outside this editor.', 409)
  await Promise.all([
    assertAbsentOnMain(token, `content/posts/${slug}.mdx`),
    ...images.flatMap((image) => [assertAbsentOnMain(token, image.path), ...(image.optimized ? [assertAbsentOnMain(token, image.optimized)] : [])]),
  ])
  beforeMerge?.()
  const result = await github<{ merged: boolean; message: string }>(`${repo}/pulls/${number}/merge`, token, 'PUT', {
    sha: expectedSha,
    merge_method: 'merge',
  })
  if (!result.merged) throw new GithubError(`GitHub did not merge the draft: ${result.message}`, 409)
}
