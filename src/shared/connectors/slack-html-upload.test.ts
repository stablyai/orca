import { expect, it } from 'vitest'
import { slackHtmlUploadBytes } from './slack-html-upload'

const send = (page: string, name = 'page.html', maxBytes = 1024) =>
  slackHtmlUploadBytes(name, Buffer.from(page), maxBytes).toString()

it.each([
  [
    '<p>정원\n.v2 </p>\n<STYLE media="a\n.b">\n.v2 {}\r\n\r\n\t.text{}\nh1{}\n</STYLE>\n.end',
    '<p>정원\n.v2 </p>\n<STYLE media="a\n.b"> .v2 {}    \t.text{}\nh1{}\n</STYLE>\n.end'
  ],
  ['<style>/* C:\\\n.text {} */</style>', '<style>/* C:\\ .text {} */</style>'],
  [
    '<style>.a-\\[\\\'\\\'\\]{b:"<c>"}\n.text{}</style>',
    '<style>.a-\\[\\\'\\\'\\]{b:"<c>"} .text{}</style>'
  ],
  [
    '<br/>1 < 2<style type="text/css">\n.v2 {}</style>',
    '<br/>1 < 2<style type="text/css"> .v2 {}</style>'
  ]
])('turns only line breaks before a "." in the CSS into spaces: %j', (page, sent) => {
  expect(send(page)).toBe(sent)
})

const STYLE = '<style>\n.a{}</style>'

it.each([
  `<meta http-equiv="Content-Security-Policy" content="style-src 'sha256-abc='">${STYLE}`,
  '<style>.\\61\r\n.b{}</style>',
  '<style>a::after{content:"\\21\r\n.b"}</style>',
  '<style>a::after{content:"x\\\n.b"}</style>',
  '<style>a::after{content:"x\n.b{}</style>',
  '<style type="text/less">// a\n.b{}</style>',
  '<style title="</style>">\n.a{}</style>',
  '<style>\n.a{}\n<p>hi</p>',
  '<style>\n.a{} </style ',
  '<svg><style/><text>A\n.B</text><style></style></svg>',
  '<svg><style/></svg><script>x // c\n.b()</script><style>a{}</style>',
  '<svg><style><!-- </style><pre>\n.a</pre> --></style></svg>',
  '<script>a = "<style>" // x\n.concat("</style>")</script>',
  '<script data-x="</script>">a = "<style>" // x\n.concat("</style>")</script>',
  `<script>\n${STYLE}`,
  '<div data-x="<style>"></div><script>a // c\n.b()</script><style>h1{}</style>',
  '<input value="<style>\n.a</style>">',
  `<pre>${STYLE}</pre>`,
  `<textarea>${STYLE}</textarea>`,
  `<title>${STYLE}</title>`,
  `<xmp>${STYLE}</xmp>`,
  `<plaintext>${STYLE}`,
  `<!-- ${STYLE} -->`,
  `<!-- a --!><script>x // c\n.b()</script> -->${STYLE}`,
  `<!-->${STYLE}<!-- -->`
])('leaves %j alone', (page) => {
  expect(send(page)).toBe(page)
})

it('leaves other files, other encodings and pages over the limit alone', () => {
  expect(send(STYLE)).not.toBe(STYLE)
  expect(send(STYLE, 'page.txt')).toBe(STYLE)
  expect(send(STYLE, 'page.html', STYLE.length - 1)).toBe(STYLE)
  const latin1 = Buffer.from(`<p>caf\xe9</p>${STYLE}`, 'latin1')
  expect(slackHtmlUploadBytes('page.html', latin1, 1024)).toBe(latin1)
})
