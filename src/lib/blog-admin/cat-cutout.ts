import OpenAI, { toFile } from 'openai'
import sharp from 'sharp'
import { RequestError } from './request'

export async function createCatCutout(bytes: Buffer, client: OpenAI): Promise<Buffer> {
  let input: Buffer
  try {
    const image = sharp(bytes, { limitInputPixels: 2048 * 2048 })
    const metadata = await image.metadata()
    if (metadata.format !== 'jpeg' || !metadata.width || !metadata.height || metadata.width > 2048 || metadata.height > 2048) {
      throw new Error('Invalid image')
    }
    input = await image.rotate().jpeg().toBuffer()
  } catch {
    throw new RequestError('Could not read the JPEG image. Try another photo.', 400)
  }
  const options = {
    model: 'gpt-image-2.5-flare',
    image: await toFile(input, 'cat.jpg', { type: 'image/jpeg' }),
    prompt: 'Remove the background from this photo. Keep the whole cat, preserving its appearance and pose as closely as possible. Output only the cat on a transparent background.',
    background: 'transparent',
    output_format: 'png',
    quality: 'low',
    size: '1024x1024',
  } as const
  const result = await client.images.edit(options)
  const encoded = result.data?.[0]?.b64_json
  if (!encoded) throw new Error('Image response was empty.')
  const output = await sharp(Buffer.from(encoded, 'base64'), { limitInputPixels: 2048 * 2048 }).png({ compressionLevel: 9 }).toBuffer()
  const stats = await sharp(output).stats()
  if (stats.channels.length !== 4 || stats.channels[3].min === 255 || stats.channels[3].max === 0 || output.length > 4 * 1024 * 1024) {
    throw new Error('Image response was invalid or too large.')
  }
  return output
}
