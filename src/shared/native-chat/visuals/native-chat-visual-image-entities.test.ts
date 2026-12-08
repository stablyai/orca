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

it('decodes complete HTML attribute references once while keeping literal contexts intact', () => {
  const html = [
    '<img src="caf&eacute;.png">',
    '<img src="a&NotEqualTilde;b.svg">',
    '<img src="a&copy.png">',
    '<img src="a&copycat.png">',
    '<img src="a&copy=title.png">',
    '<img src="a&amp;eacute;.png">',
    '<img src="a&unknown;.png">',
    '<img src="price&#128;.png">',
    '<img src="&#46;&#46;/secret.png">',
    '<style>.x { background: url("a&amp;b.png") }</style>',
    '<script>const image = "file:///a&amp;b.png"</script>'
  ].join('')

  expect(
    findNativeChatVisualImageRefs(html).map(({ src, start, end }) => ({
      src,
      encoded: html.slice(start, end)
    }))
  ).toEqual([
    { src: 'café.png', encoded: 'caf&eacute;.png' },
    { src: 'a≂̸b.svg', encoded: 'a&NotEqualTilde;b.svg' },
    { src: 'a©.png', encoded: 'a&copy.png' },
    { src: 'a&copycat.png', encoded: 'a&copycat.png' },
    { src: 'a&copy=title.png', encoded: 'a&copy=title.png' },
    { src: 'a&eacute;.png', encoded: 'a&amp;eacute;.png' },
    { src: 'a&unknown;.png', encoded: 'a&unknown;.png' },
    { src: 'price€.png', encoded: 'price&#128;.png' },
    { src: 'a&amp;b.png', encoded: 'a&amp;b.png' },
    { src: 'file:///a&amp;b.png', encoded: 'file:///a&amp;b.png' }
  ])
})

it('decodes style attribute URLs only when the whole decoded CSS token remains valid', () => {
  const html = [
    '<div style="background:url(a&amp;b.png)"></div>',
    '<div style="background:url(&quot;a&amp;b.png&quot;)"></div>',
    '<div style="background:url(a&#41;.png)"></div>',
    '<div style="background:url(&quot;a&#34;.png&quot;)"></div>',
    '<div style="background:url(&quot;a&#10;.png&quot;)"></div>',
    '<div style="background:url(&quot;a&#13;.png&quot;)"></div>',
    '<div style="background:url(&quot;a&#12;.png&quot;)"></div>',
    '<div style="background:url(&quot;a&#32;b.png&quot;)"></div>',
    '<div style="background:url(&quot;a&#9;b.png&quot;)"></div>',
    '<style>.raw { background:url(a&amp;b.png) }</style>'
  ].join('')

  expect(
    findNativeChatVisualImageRefs(html).map(({ src, start, end }) => ({
      src,
      encoded: html.slice(start, end)
    }))
  ).toEqual([
    { src: 'a&b.png', encoded: 'a&amp;b.png' },
    { src: 'a&b.png', encoded: '&quot;a&amp;b.png&quot;' },
    { src: 'a b.png', encoded: '&quot;a&#32;b.png&quot;' },
    { src: 'a\tb.png', encoded: '&quot;a&#9;b.png&quot;' },
    { src: 'a&amp;b.png', encoded: 'a&amp;b.png' }
  ])
})
