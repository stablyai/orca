import { expect, it } from 'vitest'
import {
  collectNativeChatVisualFiles,
  withLegacyNativeChatIdeasAsList,
  withoutNativeChatVisualDirectiveLines,
  withoutNativeChatVisualDirectiveLinesInBlocks
} from './native-chat-visual-markdown'

const sample = '::orca-visual{file="sample.html"}'
const actual = '::orca-visual{file="actual.html"}'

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
  expect({ copy: withoutNativeChatVisualDirectiveLines(text), files: [...files] }).toEqual({
    copy: '- ```text\n  ::orca-visual{file="sample.html"}\n  ```',
    files: ['actual.html']
  })
})

it('uses Markdown block boundaries to strip mounts but keeps single-line preview separators', () => {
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

it('counts duplicate mounts and webhooks per message before deduplicating fork files', () => {
  const text = `::orca-webhook{hook="wh_0123456789abcdef"}\n${sample}\n`.repeat(4) + actual
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual(['sample.html'])
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe('::orca-visual{file="actual.html"}')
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
