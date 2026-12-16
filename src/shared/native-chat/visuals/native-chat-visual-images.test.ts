import { expect, it } from 'vitest'
import { findNativeChatVisualImageRefs } from './native-chat-visual-images'

it('keeps script image spans across regex literals, escapes and comments and stops at an unfinished string', () => {
  const html = `<script>
    // "file:///comment.png"
    const label = 'don\\'t'
    /* 'file:///ignored.png' */
    const re = /"/
    const src = 'file:///chart.png'
    const ratio = 10 / 2
    const markup = \`<img src='file:///legend.png'>\`
    const partial = "${'\\"'.repeat(260_000)}'file:///unfinished.png'
  </script><img src="next.png">`
  const refs = findNativeChatVisualImageRefs(html)
  expect(refs.map(({ src }) => src)).toEqual([
    'file:///chart.png',
    'file:///legend.png',
    'next.png'
  ])
  for (const { start, end, src } of refs) {
    expect(html.slice(start, end)).toBe(src)
  }
})
