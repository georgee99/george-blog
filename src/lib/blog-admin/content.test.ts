import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import matter from 'gray-matter'
import { postSource, validateBody, validateDraft } from './content'
import { imagePath, imageUrl, oraclePath, validImageName } from './image'
import { optimizeCatOracleImage } from '../cat-oracle-image'
import sharp from 'sharp'

const draft = {
  title: 'A new post',
  slug: 'a-new-post',
  date: '2026-12-06',
  description: 'A description',
  tags: ['cats', 'tech'],
  body: '# Hello\n\n<img src="/meow/blog-a-new-post.png" alt="Cat" />',
}

test('new posts serialize valid front matter and retain uploaded image filenames', async () => {
  const valid = validateDraft(draft)
  await validateBody(valid.body)
  const parsed = matter(postSource(valid))
  assert.equal(parsed.data.published, true)
  assert.equal(parsed.data.title, draft.title)
  assert.deepEqual(parsed.data.tags, draft.tags)
  assert.equal(imagePath('M40.png', valid.slug), 'public/meow/blog/M40.png')
  assert.equal(imageUrl('My cat.png', valid.slug), '/meow/blog/My%20cat.png')
  assert.equal(oraclePath('M40.png'), 'public/meow/oracle/M40.webp')
  assert.equal(oraclePath('cat.webp'), null)
  assert.equal(imagePath(null, valid.slug), 'public/meow/blog-a-new-post.png')
  assert.equal(validImageName('../M40.png'), false)
  assert.equal(validImageName('cat.jpg'), true)
})

test('rejects invalid slugs and calendar dates', () => {
  assert.throws(() => validateDraft({ ...draft, slug: '../main' }), /Slug/)
  assert.throws(() => validateDraft({ ...draft, date: '2026-02-30' }), /date/)
})

test('generates the oracle WebP needed by an eligible upload', async () => {
  const image = await optimizeCatOracleImage(join('public', 'meow', 'blog', 'M38.png')).toBuffer()
  const metadata = await sharp(image).metadata()
  assert.equal(metadata.format, 'webp')
  assert.ok(metadata.width && metadata.width <= 768)
  assert.ok(metadata.height && metadata.height <= 768)
})

test('rejects executable MDX while allowing Markdown code and static images', async () => {
  await validateBody('```js\n{process.env.SECRET}\n```\n\n<img src="/meow/blog/M38.png" alt="Cat" />')
  await assert.rejects(validateBody('{process.env.SECRET}'), /expressions/)
  await assert.rejects(validateBody('import x from "x"\n\nHello'), /imports/)
  await assert.rejects(validateBody('<img src={process.env.SECRET} />'), /static/)
  await assert.rejects(validateBody('<script src="https://example.com/x.js" />'), /static/)
})

test('requires a real reference to the uploaded image, not just text in a code block', async () => {
  const path = '/meow/blog-a-new-post.png'
  await validateBody(`![Cat](${path})`, path)
  await validateBody(`<img src="${path}" alt="Cat" />`, path)
  await assert.rejects(validateBody(`\`\`\`\n${path}\n\`\`\``, path), /Insert the uploaded cat image/)
  const encoded = imageUrl('My cat.png', 'post')
  await validateBody(`<img src="${encoded}" alt="Cat" />`, encoded)
  await validateBody(`![Cat](${encoded})`, encoded)
})
