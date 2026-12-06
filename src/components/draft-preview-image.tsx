'use client'

import { createContext, useContext, type ComponentPropsWithoutRef } from 'react'

export const DraftImageContext = createContext({ path: '', data: '' })

export function DraftPreviewImage({ src, alt, ...props }: ComponentPropsWithoutRef<'img'>) {
  const image = useContext(DraftImageContext)
  // The uploaded image is not in the local public directory until its branch deploys.
  const actualSrc = src === image.path && image.data ? image.data : src
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} src={actualSrc} alt={alt ?? ''} />
}
