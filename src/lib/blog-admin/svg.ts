import { SaxesParser } from 'saxes'

const elements = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line',
  'polyline', 'polygon', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop',
  'clipPath', 'mask', 'pattern', 'symbol', 'use',
])

export function validateSvg(bytes: Uint8Array): void {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const parser = new SaxesParser({ xmlns: true })
  let root = false
  parser.on('doctype', () => { throw new Error('SVG doctype is not allowed.') })
  parser.on('processinginstruction', () => { throw new Error('SVG processing instructions are not allowed.') })
  parser.on('opentag', (tag) => {
    if (tag.uri !== 'http://www.w3.org/2000/svg' || !elements.has(tag.local)) {
      throw new Error('SVG contains an unsupported element.')
    }
    if (!root) {
      if (tag.local !== 'svg') throw new Error('SVG root element is required.')
      root = true
    }
    for (const attr of Object.values(tag.attributes)) {
      if (attr.uri === 'http://www.w3.org/2000/xmlns/') continue
      if (/^on/i.test(attr.local) || (attr.uri && attr.uri !== 'http://www.w3.org/1999/xlink' && attr.uri !== 'http://www.w3.org/XML/1998/namespace')) {
        throw new Error('SVG contains an unsupported attribute.')
      }
      if ((attr.uri === 'http://www.w3.org/1999/xlink' && attr.local !== 'href') ||
          (attr.uri === 'http://www.w3.org/XML/1998/namespace' && attr.local !== 'space')) {
        throw new Error('SVG contains an unsupported attribute.')
      }
      if (attr.local === 'href' && !/^#[A-Za-z_][\w:.-]*$/.test(attr.value)) {
        throw new Error('SVG links must refer to local elements.')
      }
      for (const match of attr.value.matchAll(/url\s*\(/gi)) {
        if (!/^url\s*\(\s*(?:#[A-Za-z_][\w:.-]*|(["'])#[A-Za-z_][\w:.-]*\1)\s*\)/i.test(attr.value.slice(match.index))) {
          throw new Error('SVG external resources are not allowed.')
        }
      }
      if (/javascript\s*:|expression\s*\(|@import|\\|[\x00-\x08\x0b\x0c\x0e-\x1f]/i.test(attr.value)) {
        throw new Error('SVG contains unsafe content.')
      }
    }
  })
  parser.write(text).close()
  if (!root) throw new Error('SVG root element is required.')
}
