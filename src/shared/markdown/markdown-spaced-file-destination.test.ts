import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { expect, it } from 'vitest'
import { routeNativeChatHref } from '../native-chat/file-access/native-chat-href-routing'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'

const chat = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)

function destinations(markdown: string): string[] {
  const urls: string[] = []
  visit(chat.parse(markdown), (node) => {
    if (node.type === 'link' || node.type === 'image') {
      urls.push(node.title ? `${node.url} (${node.title})` : node.url)
    }
  })
  return urls
}

it.each([
  [
    '![a](/Users/ann/Application Support/shot (1).png)',
    '/Users/ann/Application Support/shot (1).png'
  ],
  ['![a](C:\\Users\\Ann Lee\\.orca\\my shot.png)', 'C:\\Users\\Ann Lee\\.orca\\my shot.png'],
  ['[a](file:///Users/ann/My Docs/a.md)', 'file:///Users/ann/My Docs/a.md'],
  ['[a](docs/my folder/a.ts:12)', 'docs/my folder/a.ts:12']
])('reads the spaced file path in %s', (markdown, url) => {
  expect(destinations(markdown)).toEqual([url])
})

it('keeps the line number, title and following text separate on Windows route links', () => {
  const markdown = String.raw`[page](C:\My Repo\app\(auth)\login\page\).tsx:12 "Login") here`
  expect(chat.parse(markdown).children).toMatchObject([
    {
      children: [
        { type: 'link', url: String.raw`C:\My Repo\app\(auth)\login\page).tsx:12`, title: 'Login' },
        { type: 'text', value: ' here' }
      ]
    }
  ])
})

it('keeps route separators distinct from escaped parentheses in filenames', () => {
  const raw = String.raw`![a](C:\repo\(auth)/a\(1\).png) [b](C:\\app\\(auth)\\a\).png)`
  expect(destinations(raw)).toEqual([
    String.raw`C:\repo\(auth)/a(1).png`,
    String.raw`C:\app\(auth)\a).png`
  ])
})

it.each([
  ['![a](/docs/a(b).png "hello)world")', ['/docs/a(b).png (hello)world)']],
  ['[a](/x/y and [b](/z/w.png))', ['/z/w.png']],
  ['[a](/x/y z.png "title") [b](foo bar) `[c](/x/y z.png)`', []],
  ['[a](vscode://x/y z.png) [b](//host/y z.png) [c](file://host/y z.png)', []],
  ['[a.ts](/repo/src/a.ts line 42)', []],
  ['[both](src/a.ts, src/b.ts)', []],
  ['[1](see src/a.ts)', []],
  ['arr[0](x / y.length)', []],
  ['[1](and/or section 2.3)', []],
  ['[a](/x/y z?.md) [b](/x/y 50%20z.md)', []],
  ['Logs (see [logs](C:\\Users\\Ann Lee\\)) are kept', ['C:\\Users\\Ann Lee\\']]
])('keeps the Markdown rules for %s', (markdown, urls) => {
  expect(destinations(markdown)).toEqual(urls)
})

it('opens a Windows path that markdown-it percent-encoded', () => {
  expect(routeNativeChatHref('C:%5CUsers%5CAnn%20Lee%5Cshot.png')).toMatchObject({
    kind: 'file',
    pathText: 'C:\\Users\\Ann Lee\\shot.png'
  })
})

it('reads a single unambiguous Codex destination without interpreting path markup', () => {
  const urls = destinations(
    [
      ':codex-file-citation{purpose="output" path="C:\\[Exports]\\Q 1.xlsx"}',
      ':codex-file-citation{path="/one file.pdf" path="/other.pdf" purpose="output"}',
      ':codex-file-citation{path="//server/share/file a.pdf" purpose="source"}',
      ':codex-file-citation{path="https://example.org/report?id=12#page=2" purpose="source"}'
    ].join('\n')
  )
  expect(urls.map(routeNativeChatHref)).toEqual([
    {
      kind: 'file',
      pathText: 'C:\\[Exports]\\Q 1.xlsx',
      line: null,
      column: null,
      pathKind: 'literal'
    },
    { kind: 'web', url: 'https://example.org/report?id=12#page=2' }
  ])
})
