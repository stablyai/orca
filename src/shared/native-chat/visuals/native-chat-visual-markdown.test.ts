import { expect, it } from 'vitest'
import {
  parseNativeChatDirectiveLine,
  type NativeChatDirective
} from './native-chat-visual-directive'
import { scanNativeChatDirectiveLines } from './native-chat-visual-line-scan'
import {
  collectNativeChatVisualFiles,
  nativeChatMountedDirectives,
  withLegacyNativeChatIdeasAsList,
  withoutMountedNativeChatVisualDirectiveLines,
  withoutNativeChatVisualDirectiveLines,
  withoutNativeChatVisualDirectiveLinesInBlocks
} from './native-chat-visual-markdown'

const sample = '::orca-visual{file="sample.html"}'
const actual = '::orca-visual{file="actual.html"}'

it('resumes after confirmed mounts without treating an internal BOM as a document prefix', () => {
  const prefix = `- one\r\n> two\r\n~~~js\n${sample}\n~~~~\t\r${actual}\r\n`
  const text = `${prefix}\uFEFF${sample}\r- item\n  ${sample}\n${actual}`
  const lines = new Map<number, NativeChatDirective>()
  expect(scanNativeChatDirectiveLines(text, parseNativeChatDirectiveLine, lines, 8)).toEqual({
    fallbackOffset: prefix.length,
    fallbackLine: 7
  })
  expect([...lines.keys()]).toEqual([6])
  expect([...nativeChatMountedDirectives(text).keys()]).toEqual([6, 10])
})

it('stops at eight confirmed mounts before an ambiguous suffix', () => {
  const pair = `${sample}\n::orca-webhook{hook="wh_0123456789abcdef"}\n`
  const text = `${pair.repeat(4)}$$\n${actual}`
  const lines = new Map<number, NativeChatDirective>()
  expect(scanNativeChatDirectiveLines(text, parseNativeChatDirectiveLine, lines, 8)).toBeUndefined()
  expect([...lines.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
})

it('keeps indented code across a blank when probing a possible list interruption', () => {
  for (const text of [`    code\n\n-\n  ${actual}`, `\tcode\r\n\t\r\n2. item\r\n   ${actual}`]) {
    expect([...nativeChatMountedDirectives(text).keys()]).toEqual([4])
  }
})

it('restarts at an outdented list after a blank and shares the remaining mount budget', () => {
  const prefix = [...Array<string>(7).fill(sample), 'summary', '', ''].join('\n')
  const text = `${prefix}- item\n  ${sample}\n${actual}\n${sample}`
  const lines = new Map<number, NativeChatDirective>()
  expect(scanNativeChatDirectiveLines(text, parseNativeChatDirectiveLine, lines, 8)).toEqual({
    fallbackOffset: prefix.length,
    fallbackLine: 10
  })
  expect([...nativeChatMountedDirectives(text).keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 12])
})

it('counts UTF-16 units after flow indentation and preserves micromark tab and NUL handling', () => {
  const lines = [
    `\uFEFF   ${sample.padEnd(512)}`,
    `   ${sample.padEnd(513)}`,
    `${sample.padEnd(511)}\t`,
    ` ${sample.padEnd(511)}\t`,
    `\t${sample}`,
    `    ${sample}`,
    '::orca-visual{file="actual.html" title="a\0b"}'
  ]
  const mounted = nativeChatMountedDirectives(lines.join('\r'))
  expect([...mounted.keys()]).toEqual([1, 3, 7])
  expect(mounted.get(7)).toEqual({
    kind: 'visual',
    value: { file: 'actual.html', title: 'a\uFFFDb' }
  })
  expect(withLegacyNativeChatIdeasAsList('   ::orca-idea{text="a\0b"}')).toBe('- a\uFFFDb')
})

it('interrupts content, table rows and lazy continuations but leaves container children literal', () => {
  const examples: [string, number[]][] = [
    [`[ref]: /url\n'open\n${actual}\nclose'`, [3]],
    [`| h |\n| --- |\n${actual}\n---`, [3]],
    [`> quote\nlazy\n${actual}`, [3]],
    [`- item\nlazy\n ${actual}`, [3]],
    [`-\n  ${sample}\n${actual}`, [3]],
    [`- item\n\n  ${sample}\n\n out\n  ${actual}`, [6]],
    [`1. item\n\n  \`\`\`\nnormal\n${sample}`, []],
    [`<not_tag\n\`\`\`\n\n${sample}`, []],
    [`[^a]: - item\n  ${actual}`, [2]],
    [`[^a]: note\n  ${actual}`, [2]],
    [`[^a]:\n    ${sample}\n${actual}`, [3]],
    [`$$\n${actual}\n$$ x`, [2]],
    [`\\[ a\n\\[ a\n\\] x\n\n${actual}`, [5]],
    [`$$$\n\n${sample}\n$$\n${sample}\n$$$\n${actual}`, [7]],
    [`\\[\n\n${sample}\n\\]\n${actual}`, [5]]
  ]
  for (const opener of ['> ```', '> - item', '> $$', '> \\[']) {
    examples.push([`${opener}\n  ${actual}`, [2]])
  }
  for (const [source, expected] of examples) {
    expect([...nativeChatMountedDirectives(source).keys()], source).toEqual(expected)
  }
})

it('only resets blank-terminated HTML on ASCII blank lines', () => {
  for (const opener of [
    '<PRE>',
    '<script>',
    '<style>',
    '<textarea>',
    '<!--',
    '<?',
    '<!A',
    '<![CDATA['
  ]) {
    expect(nativeChatMountedDirectives(`${opener}\n \t\n${sample}`).size, opener).toBe(0)
  }
  for (const opener of ['<div>', '<custom-tag>', '</custom-tag>']) {
    const text = `${opener}\n\u00a0\n${sample}\n \t\n${actual}`
    expect([...nativeChatMountedDirectives(text).keys()], opener).toEqual([5])
  }
})

it('uses visual flow during idea conversion and the rewritten list during mount selection', () => {
  const idea = '::orca-idea{text="Try it"}'
  const text = `- item\n${actual}\n  ${idea}\n  ${sample}`
  expect(withLegacyNativeChatIdeasAsList(text)).toBe(`- item\n${actual}\n- Try it\n  ${sample}`)
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe(`- item\n  ${idea}\n  ${sample}`)
  expect(withoutNativeChatVisualDirectiveLinesInBlocks([idea, `  ${sample}`, actual])).toBe(
    `${idea}\n  ${sample}`
  )
})

it('collects and strips only visuals outside rejected or closed flow math', () => {
  const rejected = `${'\\[ a\n\n'.repeat(32)}\\] x`
  const math = '\\[\n::orca-visual{file="ignored.html"}\n\\]'
  const text = [rejected, actual, math].join('\n\n')
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual(['actual.html'])
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe([rejected, math].join('\n\n'))
})

it('copies the list-fenced example and forks only the following visual (#65263)', () => {
  const text =
    '- ```text\n  ::orca-visual{file="sample.html"}\n  ```\n\n::orca-visual{file="actual.html"}'
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect({ copy: withoutMountedNativeChatVisualDirectiveLines(text), files: [...files] }).toEqual({
    copy: '- ```text\n  ::orca-visual{file="sample.html"}\n  ```',
    files: ['actual.html']
  })
})

it('uses Markdown block boundaries to strip directives but keeps single-line preview separators', () => {
  const chart = '::orca-visual{file="chart.html"}'
  expect(withoutNativeChatVisualDirectiveLinesInBlocks(['<div>Summary</div>', chart])).toBe(
    '<div>Summary</div>'
  )
  const chunks = [
    'Title\r\n<div>Summary</div>',
    chart,
    '| A | B |\n| - | - |\n| 1 | 2 |',
    '::orca-webhook{hook="wh_fedcba9876543210"}\rNext',
    'End'
  ]
  expect(withoutNativeChatVisualDirectiveLinesInBlocks(chunks)).toBe(
    'Title\r\n<div>Summary</div>\n| A | B |\n| - | - |\n| 1 | 2 |\nNext\nEnd'
  )
  expect(withoutNativeChatVisualDirectiveLinesInBlocks(['Start\r', chart, 'End'])).toBe(
    'Start\r\nEnd'
  )
})

it('leaves nested and non-flow lines byte-for-byte intact', () => {
  const text = [
    '',
    '- ',
    `  ${sample}`,
    `- - ${sample}`,
    `> ${sample}`,
    '',
    `[^note]: ${sample}`,
    '',
    '| title |',
    '| --- |',
    `| ${sample} |`,
    '',
    `    ${sample}`,
    '',
    'paragraph',
    `    ${sample}`,
    '',
    '<div>',
    sample,
    '</div>',
    '',
    '<pre>',
    sample,
    '</pre>',
    '<!--',
    sample,
    '-->',
    '$$',
    sample,
    '$$',
    '\\[',
    sample,
    '\\]',
    ''
  ].join('\n')
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe(text)
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual([])
})

it('keeps the ninth directive in transcript copy only and preserves nested examples', () => {
  const example = `- ~~~\n  ${sample}\n  ~~~`
  const chunks = [
    example,
    ...Array<string>(8).fill(sample),
    '::orca-webhook{hook="wh_0123456789abcdef"}'
  ]
  const text = chunks.join('\n')
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe(example)
  expect(withoutNativeChatVisualDirectiveLinesInBlocks(chunks)).toBe(example)
  expect(withoutMountedNativeChatVisualDirectiveLines(text)).toBe(
    `${example}\n::orca-webhook{hook="wh_0123456789abcdef"}`
  )
})

it('counts duplicate mounts and webhooks per message before deduplicating fork files', () => {
  const text = `::orca-webhook{hook="wh_0123456789abcdef"}\n${sample}\n`.repeat(4) + actual
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual(['sample.html'])
  collectNativeChatVisualFiles(actual, files)
  expect([...files]).toEqual(['sample.html', 'actual.html'])
})

it('matches physical lines across a BOM, CRLF and lone CR without normalizing kept lines', () => {
  const text = `\uFEFF${sample}\r\n  first\r\n\r\n${actual}\r\r  last\rnext`
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe('  first\r\n\r\n  last\rnext')
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual(['sample.html', 'actual.html'])
})

it('converts only top-level legacy ideas outside literal blocks', () => {
  const idea = '::orca-idea{text="Try this"}'
  const literal = [
    '- ~~~',
    `  ${idea}`,
    '  ~~~',
    '- item',
    `  ${idea}`,
    '',
    '<pre>',
    idea,
    '</pre>',
    '$$',
    idea,
    '$$'
  ].join('\r\n')
  expect(withLegacyNativeChatIdeasAsList(`${literal}\r\n${idea}\r\n`)).toBe(
    `${literal}\r\n- Try this\r\n`
  )
})
