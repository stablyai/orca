import { expect, it } from 'vitest'
import {
  composeNativeChatVisualImages,
  findNativeChatVisualImageRefs
} from './native-chat-visual-images'

it('reads decoded image filenames while replacing their original HTML attribute spans', () => {
  const html = '<img alt="A &amp; B" src="a&amp;b.png"><svg><image href="plot&#32;2.svg"/></svg>'
  const refs = findNativeChatVisualImageRefs(html)

  expect(refs.map(({ src, start, end }) => ({ src, encoded: html.slice(start, end) }))).toEqual([
    { src: 'a&b.png', encoded: 'a&amp;b.png' },
    { src: 'plot 2.svg', encoded: 'plot&#32;2.svg' }
  ])
  expect(
    composeNativeChatVisualImages(
      html,
      refs,
      new Map([
        ['a&b.png', { ok: true, revision: 'png', uri: 'data:image/png;base64,aW1hZ2U=', bytes: 5 }],
        [
          'plot 2.svg',
          { ok: true, revision: 'svg', uri: 'data:image/svg+xml;base64,c3Zn', bytes: 3 }
        ]
      ]),
      {
        not_found: 'not found',
        not_an_image: 'not an image',
        too_large: 'too large',
        unavailable: 'unavailable'
      }
    )
  ).toBe(
    '<img alt="A &amp; B" src="data:image/png;base64,aW1hZ2U="><svg><image href="data:image/svg+xml;base64,c3Zn"/></svg>'
  )
})
