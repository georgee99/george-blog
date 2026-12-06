'use client'

import Markdown, { type Components } from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import { DraftImageContext, DraftPreviewImage } from '@/components/draft-preview-image'

const schema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    img: [...(defaultSchema.attributes?.img ?? []), 'className', 'loading'],
  },
}

const components: Components = {
  img: ({ src, alt, width, height, className, loading }) => (
    <DraftPreviewImage src={src} alt={alt} width={width} height={height} className={className} loading={loading} />
  ),
}

export default function WritingPreview({ body, imageUrl, image }: { body: string; imageUrl: string; image: string }) {
  return (
    <DraftImageContext.Provider value={{ path: imageUrl, data: image }}>
      <div className="prose max-h-96 max-w-none overflow-auto border border-neutral-300 p-4 dark:prose-invert dark:border-neutral-700">
        <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, [rehypeSanitize, schema]]} components={components}>
          {body}
        </Markdown>
      </div>
    </DraftImageContext.Provider>
  )
}
