import { describe, expect, it } from 'vitest'
import { readSvgIntrinsicSize } from './svg-document'

const SIZE = { width: 640, height: 480 }
const XMLNS = 'xmlns="http://www.w3.org/2000/svg"'

describe('readSvgIntrinsicSize', () => {
  it.each([
    [
      'a quoted > before the size',
      `<svg ${XMLNS} aria-label="A > B" width="640" height="480"></svg>`
    ],
    [
      'an svg tag inside a leading comment',
      `<!-- <svg width="1" height="1"> --><svg ${XMLNS} width="640" height="480"/>`
    ],
    [
      'a size inside another attribute value',
      `<svg ${XMLNS} aria-label='w width="1" height="1"' width="640" height="480"/>`
    ],
    [
      'a prolog with a declaration, instruction and internal subset',
      `<?xml version="1.0"?>\n<?xml-stylesheet href="a.css" note="<svg width='1' height='1'>"?>\n` +
        `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n` +
        `  <!ENTITY e "<svg width='1' height='1'>">\n  <!-- ]> <svg width="1" height="1"> -->\n]>\n` +
        `<svg:svg xmlns:svg="http://www.w3.org/2000/svg" width="640" height="480"/>`
    ]
  ])('reads the root size past %s', (_, markup) => {
    expect(readSvgIntrinsicSize(markup)).toEqual(SIZE)
  })

  it('has no size for an unterminated comment', () => {
    expect(readSvgIntrinsicSize(`<!-- <svg width="640" height="480">`)).toBeNull()
  })
})
