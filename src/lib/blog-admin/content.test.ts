import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import matter from 'gray-matter'
import { postSource, validateBody, validateDraft } from './content'
import { imagePath, imageUrl, insertUploadedImage, oraclePath, validImageName } from './image'
import { optimizeCatOracleImage } from '../cat-oracle-image'
import { validateSvg } from './svg'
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

test('appends an uploaded image using its filename and responsive styling', async () => {
  const url = imageUrl('My cat.png', 'post')
  const body = insertUploadedImage('# Hello', 'My cat.png', 'post', 'cat')
  assert.equal(body, '# Hello\n\n<img src="/meow/blog/My%20cat.png" alt="My cat.png" className="mx-auto block w-120 max-w-full h-auto" />')
  assert.equal(insertUploadedImage('', 'a&b.svg', 'post', 'other'), '<img src="/inserts/a%26b.svg" alt="a&amp;b.svg" className="mx-auto block w-120 max-w-full h-auto" />')
  await validateBody(body, url)
})

test('accepts static SVG diagrams and rejects executable or external content', async () => {
  validateSvg(await readFile(join('public', 'inserts', 'EVALUATOR_OPTIMISED_WORKFLOW.svg')))
  const svg = (content: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`)
  validateSvg(svg('<defs><linearGradient id="a"><stop offset="0" /></linearGradient></defs><rect fill="url(#a)"/>'))
  validateSvg(svg(`<rect fill="url( '#a' )" stroke='url( "#a" )'/>`))
  assert.throws(() => validateSvg(svg('<script>alert(1)</script>')), /unsupported element/)
  assert.throws(() => validateSvg(svg('<rect onload="alert(1)" />')), /unsupported attribute/)
  assert.throws(() => validateSvg(svg('<rect fill="url(https://example.com/a)" />')), /external/)
  assert.throws(() => validateSvg(svg(`<rect style="fill:url('#a');filter:url('https://example.com/a')" />`)), /external/)
  assert.throws(() => validateSvg(svg('<use href="https://example.com/a" />')), /local/)
  assert.throws(() => validateSvg(Buffer.from('<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>')), /doctype/)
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
  await assert.rejects(validateBody(`\`\`\`\n${path}\n\`\`\``, path), /Insert the uploaded image/)
  const encoded = imageUrl('My cat.png', 'post')
  await validateBody(`<img src="${encoded}" alt="Cat" />`, encoded)
  await validateBody(`![Cat](${encoded})`, encoded)
})
