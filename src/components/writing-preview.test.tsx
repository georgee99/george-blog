import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import WritingPreview from './writing-preview'

test('renders Markdown, GFM and the uploaded MDX image in the writing preview', () => {
  const body = '# Hello\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<img src="/meow/blog-post.png" alt="Cat" className="rounded" loading="lazy" />'
  const html = renderToStaticMarkup(<WritingPreview body={body} images={{ '/meow/blog-post.png': 'data:image/png;base64,Y2F0' }} />)
  assert.match(html, /<h1>Hello<\/h1>/)
  assert.match(html, /<table>/)
  assert.match(html, /src="data:image\/png;base64,Y2F0"/)
  assert.match(html, /alt="Cat"/)
  assert.match(html, /class="rounded"/)
  assert.match(html, /loading="lazy"/)
})

test('sanitizes raw HTML while a draft is being edited', () => {
  const html = renderToStaticMarkup(<WritingPreview body={'<script>alert(1)</script>\n\n<img src="/cat.png" onerror="alert(1)" />'} images={{}} />)
  assert.doesNotMatch(html, /<script|onerror/i)
})

test('shows an uploaded image whose filename contains spaces', () => {
  const imageUrl = '/meow/blog/My%20cat.png'
  const html = renderToStaticMarkup(<WritingPreview body={`<img src="${imageUrl}" alt="Cat" />`} images={{ [imageUrl]: 'data:image/png;base64,Y2F0' }} />)
  assert.match(html, /src="data:image\/png;base64,Y2F0"/)
  const markdown = renderToStaticMarkup(<WritingPreview body={`![Cat](${imageUrl})`} images={{ [imageUrl]: 'data:image/png;base64,Y2F0' }} />)
  assert.match(markdown, /src="data:image\/png;base64,Y2F0"/)
})

test('previews multiple uploaded images independently', () => {
  const html = renderToStaticMarkup(<WritingPreview body={'<img src="/meow/blog/cat.png" alt="Cat" />\n\n<img src="/inserts/chart.svg" alt="Chart" />'} images={{
    '/meow/blog/cat.png': 'data:image/png;base64,Y2F0',
    '/inserts/chart.svg': 'data:image/svg+xml;base64,PHN2Zy8+',
  }} />)
  assert.match(html, /src="data:image\/png;base64,Y2F0"/)
  assert.match(html, /src="data:image\/svg\+xml;base64,PHN2Zy8\+"/)
})
