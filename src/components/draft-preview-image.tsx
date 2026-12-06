'use client'

import { createContext, useContext, type ComponentPropsWithoutRef } from 'react'

export const DraftImageContext = createContext<Record<string, string>>({})

export function DraftPreviewImage({ src, alt, ...props }: ComponentPropsWithoutRef<'img'>) {
  const images = useContext(DraftImageContext)
  // The uploaded image is not in the local public directory until its branch deploys.
  const actualSrc = typeof src === 'string' ? images[src] || src : src
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} src={actualSrc} alt={alt ?? ''} />
}
