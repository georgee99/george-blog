import assert from 'node:assert/strict'
import test from 'node:test'
import { listDrafts, loadDraft, loadDraftImage, previewStatus, publishDraft, savePreview } from './github'
import type { BlogDraft } from './content'

const sha = 'a'.repeat(40)
const draft: BlogDraft = { title: 'Post', slug: 'post', date: '2026-12-06', description: 'Description', tags: [], body: 'Hello' }
const pull = {
  number: 12, state: 'open', merged: false, html_url: 'https://github.com/georgee99/george-blog/pull/12',
  head: { ref: 'blog-admin/post-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sha, repo: { full_name: 'georgee99/george-blog' } },
  base: { ref: 'main', repo: { full_name: 'georgee99/george-blog' } },
}
const files = [
  { filename: 'content/posts/post.mdx', status: 'added' },
  { filename: 'public/meow/blog-post.png', status: 'added' },
]

function mockGithub(handler: (path: string, method: string, body: unknown) => unknown) {
  const original = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const result = handler(`${url.pathname}${url.search}`, init?.method ?? 'GET', body)
    if (result instanceof Error) return new Response('{}', { status: 404 })
    return Response.json(result)
  }
  return () => { globalThis.fetch = original }
}

test('preview status matches the current SHA and Vercel deployment', async () => {
  const restore = mockGithub((path) => {
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return files
    if (path.includes('/deployments?')) return [
      { id: 1, sha: 'b'.repeat(40), environment: 'Preview', creator: { login: 'vercel[bot]' } },
      { id: 2, sha, environment: 'Preview', creator: { login: 'vercel[bot]' } },
    ]
    if (path.includes('/deployments/2/statuses')) return [{ state: 'success', environment_url: 'https://example.vercel.app' }]
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    const result = await previewStatus('test', 12, 'post')
    assert.equal(result.state, 'ready')
    assert.equal(result.url, 'https://example.vercel.app/blog/post')
    assert.equal(result.sha, sha)
  } finally { restore() }
})

test('publish rejects unreviewed SHAs and changes outside the post and image', async () => {
  let mergeCalls = 0
  let unexpectedFile = false
  const restore = mockGithub((path, method) => {
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return unexpectedFile ? [...files, { filename: 'package.json', status: 'modified' }] : files
    if (path.includes('/deployments?')) return [{ id: 2, sha, environment: 'Preview', creator: { login: 'vercel[bot]' } }]
    if (path.includes('/deployments/2/statuses')) return [{ state: 'success', environment_url: 'https://example.vercel.app' }]
    if (path.endsWith('/merge') && method === 'PUT') { mergeCalls++; return { merged: true } }
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    await assert.rejects(publishDraft('test', 12, 'post', 'b'.repeat(40)), /latest draft/)
    unexpectedFile = true
    await assert.rejects(publishDraft('test', 12, 'post', sha), /exactly/)
    assert.equal(mergeCalls, 0)
  } finally { restore() }
})

test('preview creates one commit containing both files, then its branch and PR', async () => {
  const writes: Array<{ path: string; body: unknown }> = []
  const restore = mockGithub((path, method, body) => {
    if (path.includes('/contents/')) return new Error('not found')
    if (path.endsWith('/git/ref/heads/main')) return { object: { sha } }
    if (path.endsWith(`/git/commits/${sha}`)) return { tree: { sha: 'base-tree' } }
    if (method === 'POST') {
      writes.push({ path, body })
      if (path.endsWith('/git/blobs')) return { sha: 'blob' }
      if (path.endsWith('/git/trees')) return { sha: 'tree' }
      if (path.endsWith('/git/commits')) return { sha: 'next-sha' }
      if (path.endsWith('/git/refs')) return { ref: 'created' }
      if (path.endsWith('/pulls')) return pull
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    const result = await savePreview('test', draft, [{ image: Buffer.from('image'), name: null, kind: 'cat', optimized: null }])
    assert.equal(result.number, 12)
    assert.deepEqual(writes.map((entry) => entry.path.split('/').slice(-2).join('/')), [
      'git/blobs', 'git/trees', 'git/commits', 'git/refs', 'george-blog/pulls',
    ])
    const tree = writes[1].body as { tree: Array<{ path: string }> }
    assert.deepEqual(tree.tree.map((item) => item.path), ['content/posts/post.mdx', 'public/meow/blog-post.png'])
  } finally { restore() }
})

test('updating a preview rejects a branch that changed after it was reviewed', async () => {
  let writes = 0
  const restore = mockGithub((path, method) => {
    if (path.includes('/contents/')) return new Error('not found')
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return files
    if (method !== 'GET') writes++
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    await assert.rejects(savePreview('test', draft, [{ image: Buffer.from('image'), name: null, kind: 'cat', optimized: null }], 12, 'b'.repeat(40)), /branch changed/)
    assert.equal(writes, 0)
  } finally { restore() }
})

test('preview commits the original filename and matching optimized oracle image', async () => {
  const writes: Array<{ path: string; body: unknown }> = []
  const restore = mockGithub((path, method, body) => {
    if (path.includes('/contents/')) return new Error('not found')
    if (path.endsWith('/git/ref/heads/main')) return { object: { sha } }
    if (path.endsWith(`/git/commits/${sha}`)) return { tree: { sha: 'base-tree' } }
    if (method === 'POST') {
      writes.push({ path, body })
      if (path.endsWith('/git/blobs')) return { sha: `blob-${writes.length}` }
      if (path.endsWith('/git/trees')) return { sha: 'tree' }
      if (path.endsWith('/git/commits')) return { sha: 'next-sha' }
      if (path.endsWith('/git/refs')) return { ref: 'created' }
      if (path.endsWith('/pulls')) return pull
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    await savePreview('test', draft, [{ image: Buffer.from('image'), name: 'M40.png', kind: 'cat', optimized: Buffer.from('oracle') }])
    const tree = writes.find((item) => item.path.endsWith('/git/trees'))?.body as { tree: Array<{ path: string }> }
    assert.deepEqual(tree.tree.map((item) => item.path), [
      'content/posts/post.mdx', 'public/meow/blog/M40.png', 'public/meow/oracle/M40.webp',
    ])
    await assert.rejects(savePreview('test', draft, [{ image: Buffer.from('image'), name: 'M40.png', kind: 'cat', optimized: null }]), /oracle image/)
  } finally { restore() }
})

test('creates a preview with a cat and an SVG diagram in one commit', async () => {
    let tree: { tree: Array<{ path: string }> } | undefined
    const restore = mockGithub((path, method, body) => {
      if (path.includes('/contents/')) return new Error('not found')
      if (path.endsWith('/git/ref/heads/main')) return { object: { sha } }
      if (path.endsWith(`/git/commits/${sha}`)) return { tree: { sha: 'base-tree' } }
      if (path.endsWith('/git/blobs') && method === 'POST') return { sha: 'blob' }
      if (path.endsWith('/git/trees')) { tree = body as typeof tree; return { sha: 'tree' } }
      if (path.endsWith('/git/commits')) return { sha: 'next-sha' }
      if (path.endsWith('/git/refs')) return { ref: 'created' }
      if (path.endsWith('/pulls')) return pull
      throw new Error(`Unexpected request: ${path}`)
    })
    try {
      await savePreview('test', draft, [
        { image: Buffer.from('cat'), name: 'M40.png', kind: 'cat', optimized: Buffer.from('oracle') },
        { image: Buffer.from('diagram'), name: 'workflow.svg', kind: 'other', optimized: null },
      ])
      assert.deepEqual(tree?.tree.map((item) => item.path), [
        'content/posts/post.mdx', 'public/meow/blog/M40.png', 'public/meow/oracle/M40.webp', 'public/inserts/workflow.svg',
      ])
    } finally { restore() }
})

test('removes dropped images from an updated preview and protects its reviewed SHA', async () => {
    let tree: { tree: Array<{ path: string; sha: string | null }> } | undefined
    const restore = mockGithub((path, method, body) => {
      if (path.includes('/contents/')) return new Error('not found')
      if (path.endsWith('/pulls/12')) return pull
      if (path.includes('/pulls/12/files')) return [
        { filename: 'content/posts/post.mdx', status: 'added' },
        { filename: 'public/meow/blog/M40.png', status: 'added' },
        { filename: 'public/meow/oracle/M40.webp', status: 'added' },
        { filename: 'public/inserts/old.svg', status: 'added' },
      ]
      if (path.endsWith(`/git/commits/${sha}`)) return { tree: { sha: 'base-tree' } }
      if (path.endsWith('/git/blobs') && method === 'POST') return { sha: 'blob' }
      if (path.endsWith('/git/trees')) { tree = body as typeof tree; return { sha: 'tree' } }
      if (path.endsWith('/git/commits')) return { sha: 'next-sha' }
      if (path.includes('/git/refs/heads/') && method === 'PATCH') return {}
      throw new Error(`Unexpected request: ${path}`)
    })

    try {
      const images = [{ image: Buffer.from('cat'), name: 'M40.png', kind: 'cat' as const, optimized: Buffer.from('oracle') }]
      await assert.rejects(savePreview('test', draft, images, 12, 'b'.repeat(40)), /branch changed/)
      await savePreview('test', draft, images, 12, sha)
      assert.deepEqual(tree?.tree.find((item) => item.path === 'public/inserts/old.svg'), {
        path: 'public/inserts/old.svg', mode: '100644', type: 'blob', sha: null,
      })
    } finally { restore() }
})

test('recovers multi-image previews one image at a time', async () => {
      const source = '---\ntitle: Post\ndate: 2026-12-06\ndescription: Description\ntags: []\n---\n\nHello\n'
      const restore = mockGithub((path) => {
        if (path.endsWith('/pulls/12')) return pull
        if (path.includes('/pulls/12/files')) return [
          { filename: 'content/posts/post.mdx', status: 'added' },
          { filename: 'public/meow/blog/cat.png', status: 'added' },
          { filename: 'public/inserts/chart.svg', status: 'added' },
        ]
        if (path.includes('/contents/content/posts/post.mdx?ref=')) return { sha: 'post-blob' }
        if (path.includes('/contents/public/meow/blog/cat.png?ref=')) return { sha: 'cat-blob' }
        if (path.includes('/contents/public/inserts/chart.svg?ref=')) return { sha: 'chart-blob' }
        if (path.endsWith('/git/blobs/post-blob')) return { encoding: 'base64', content: Buffer.from(source).toString('base64'), size: source.length }
        if (path.endsWith('/git/blobs/cat-blob')) return { encoding: 'base64', content: Buffer.from('cat').toString('base64'), size: 3 }
        if (path.endsWith('/git/blobs/chart-blob')) return { encoding: 'base64', content: Buffer.from('chart').toString('base64'), size: 5 }
        throw new Error(`Unexpected request: ${path}`)
      })
      try {
        const restored = await loadDraft('test', 12, 'post')
        assert.deepEqual(restored.images, [{ name: 'cat.png', kind: 'cat' }, { name: 'chart.svg', kind: 'other' }])
        assert.equal((await loadDraftImage('test', 12, 'post', sha, 'public/inserts/chart.svg')).image, 'data:image/svg+xml;base64,Y2hhcnQ=')
        await assert.rejects(loadDraftImage('test', 12, 'post', 'b'.repeat(40), 'public/inserts/chart.svg'), /branch changed/)
        await assert.rejects(loadDraftImage('test', 12, 'post', sha, 'public/inserts/other.svg'), /not found/)
      } finally { restore() }
})

test('rejects case-insensitive image filename collisions on main', async () => {
  let writeStarted = false
  const restore = mockGithub((path) => {
    if (path.includes('/contents/public/meow/blog?')) return [{ name: 'Cat.PNG' }]
    if (path.includes('/contents/')) return []
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    await assert.rejects(savePreview('test', draft, [{ image: Buffer.from('image'), name: 'cat.png', kind: 'cat', optimized: null }], undefined, undefined, () => { writeStarted = true }), /already exists/)
    assert.equal(writeStarted, false)
  } finally { restore() }
})

test('requires the matching oracle file for eligible image drafts', async () => {
  const restore = mockGithub((path) => {
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return [
      { filename: 'content/posts/post.mdx', status: 'added' },
      { filename: 'public/meow/blog/M40.png', status: 'added' },
    ]
    throw new Error(`Unexpected request: ${path}`)
  })
  try { await assert.rejects(previewStatus('test', 12, 'post'), /required oracle asset/) } finally { restore() }
})

test('accepts a preview containing exactly the eligible image and its oracle copy', async () => {
  const restore = mockGithub((path) => {
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return [
      { filename: 'content/posts/post.mdx', status: 'added' },
      { filename: 'public/meow/blog/M40.png', status: 'added' },
      { filename: 'public/meow/oracle/M40.webp', status: 'added' },
    ]
    if (path.includes('/deployments?')) return [{ id: 2, sha, environment: 'Preview', creator: { login: 'vercel[bot]' } }]
    if (path.includes('/deployments/2/statuses')) return [{ state: 'success', environment_url: 'https://example.vercel.app' }]
    throw new Error(`Unexpected request: ${path}`)
  })
  try { assert.equal((await previewStatus('test', 12, 'post')).state, 'ready') } finally { restore() }
})

test('recovers a named WebP draft with its original filename and format', async () => {
  const source = '---\ntitle: Post\ndate: 2026-12-06\ndescription: Description\npublished: true\ntags: []\n---\n\nHello\n'
  const restore = mockGithub((path) => {
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return [
      { filename: 'content/posts/post.mdx', status: 'added' },
      { filename: 'public/meow/blog/cat.webp', status: 'added' },
    ]
    if (path.includes('/contents/content/posts/post.mdx?ref=')) return { sha: 'post-blob' }
    if (path.includes('/contents/public/meow/blog/cat.webp?ref=')) return { sha: 'image-blob' }
    if (path.endsWith('/git/blobs/post-blob')) return { encoding: 'base64', content: Buffer.from(source).toString('base64'), size: source.length }
    if (path.endsWith('/git/blobs/image-blob')) return { encoding: 'base64', content: Buffer.from('image').toString('base64'), size: 5 }
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    const restored = await loadDraft('test', 12, 'post')
    assert.deepEqual(restored.images, [{ name: 'cat.webp', kind: 'cat' }])
    assert.equal((await loadDraftImage('test', 12, 'post', sha, 'public/meow/blog/cat.webp')).image, 'data:image/webp;base64,aW1hZ2U=')
  } finally { restore() }
})

test('publish checks the reviewed SHA and uses it as the merge precondition', async () => {
  let mergeBody: unknown
  const restore = mockGithub((path, method, body) => {
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return files
    if (path.includes('/deployments?')) return [{ id: 2, sha, environment: 'Preview', creator: { login: 'vercel[bot]' } }]
    if (path.includes('/deployments/2/statuses')) return [{ state: 'success', environment_url: 'https://example.vercel.app' }]
    if (path.includes('/contents/')) return new Error('not found')
    if (path.endsWith('/merge') && method === 'PUT') { mergeBody = body; return { merged: true } }
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    await publishDraft('test', 12, 'post', sha)
    assert.deepEqual(mergeBody, { sha, merge_method: 'merge' })
  } finally { restore() }
})

test('lists and reloads a draft from its immutable branch commit', async () => {
  const source = '---\ntitle: Post\ndate: 2026-12-06\ndescription: Description\npublished: true\ntags: [cat]\n---\n\nHello\n'
  const restore = mockGithub((path) => {
    if (path.includes('/pulls?')) return [{ ...pull, title: 'Blog: Post' }]
    if (path.endsWith('/pulls/12')) return pull
    if (path.includes('/pulls/12/files')) return files
    if (path.includes('/contents/content/posts/post.mdx?ref=')) return { sha: 'post-blob' }
    if (path.includes('/contents/public/meow/blog-post.png?ref=')) return { sha: 'image-blob' }
    if (path.endsWith('/git/blobs/post-blob')) return { encoding: 'base64', content: Buffer.from(source).toString('base64'), size: source.length }
    if (path.endsWith('/git/blobs/image-blob')) return { encoding: 'base64', content: Buffer.from('image').toString('base64'), size: 5 }
    throw new Error(`Unexpected request: ${path}`)
  })
  try {
    assert.deepEqual((await listDrafts('test')).map((item) => item.slug), ['post'])
    const restored = await loadDraft('test', 12, 'post')
    assert.equal(restored.draft.date, '2026-12-06')
    assert.equal(restored.draft.body, 'Hello\n')
    assert.deepEqual(restored.images, [{ name: null, kind: 'cat' }])
    assert.equal((await loadDraftImage('test', 12, 'post', sha, 'public/meow/blog-post.png')).image, 'data:image/png;base64,aW1hZ2U=')
    assert.equal(restored.sha, sha)
  } finally { restore() }
})
