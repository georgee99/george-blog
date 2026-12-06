import sharp from 'sharp'

export function optimizeCatOracleImage(input: Buffer | string) {
  return sharp(input)
    .rotate()
    .resize(768, 768, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
}
