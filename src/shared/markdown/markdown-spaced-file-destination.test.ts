import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { expect, it } from 'vitest'
import { routeNativeChatHref } from '../native-chat/file-access/native-chat-href-routing'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'
import { isSpacedFileDestination } from './markdown-spaced-file-destination'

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

it('leaves a spaced path unlinked when its hash would start a fragment', () => {
  expect(isSpacedFileDestination('/Users/ann/My Docs/report.md#1')).toBe(false)
  expect(isSpacedFileDestination('/Users/ann/My Docs/issue.md#v1')).toBe(false)
  expect(isSpacedFileDestination('/Users/ann/My Docs/C# Guide.md')).toBe(true)
  expect(isSpacedFileDestination('/Users/ann/My Docs/issue#1.md')).toBe(true)
})
