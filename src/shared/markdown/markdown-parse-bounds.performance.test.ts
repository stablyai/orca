import { threadCpuUsage } from 'node:process'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { nativeChatFindText } from '../native-chat/find/native-chat-find-text'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'

const parser = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)

const seeds = [
  ['unbroken punctuated word', 'AV.VVx'],
  ['unbroken emphasis openers', '*x'],
  ['space-separated runs of emphasis openers', `${'*x'.repeat(500)} `],
  ['mixed emphasis openers', '*a_b* '],
  ['backtick openers', '`x '],
  ['dense short paragraphs', `${'*x'.repeat(64)}\n\n`],
  ['long hyphen thematic break', '-'],
  ['plain prose', `${'The worker checks the journal and reads the result. '.repeat(10)}\n\n`]
] as const

const fill = (seed: string, length: number): string =>
  seed.repeat(Math.ceil(length / seed.length)).slice(0, length)

function fastestMilliseconds(run: () => void): number {
  run()
  const samples = Array.from({ length: 5 }, () => {
    const start = threadCpuUsage()
    let runs = 0
    let microseconds: number
    do {
      run()
      runs += 1
      const elapsed = threadCpuUsage(start)
      microseconds = elapsed.user + elapsed.system
    } while (microseconds < 40_000)
    return microseconds / runs / 1000
  })
  return Math.min(...samples)
}

// STA-18626: Repeated punctuation and nested containers must parse linearly in both chat prose and host Find.
it.each(seeds)(
  'bounds parse and host Find at 160k for %s',
  (_, seed) => {
    const small = fill(seed, 16_000)
    const large = fill(seed, 160_000)
    parser.parse(large)
    const smallParse = fastestMilliseconds(() => void parser.parse(small))
    const largeParse = fastestMilliseconds(() => void parser.parse(large))
    const find = fastestMilliseconds(() => void nativeChatFindText(large))
    expect(largeParse).toBeLessThanOrEqual(12 * smallParse)
    expect(largeParse).toBeLessThanOrEqual(150)
    expect(find).toBeLessThanOrEqual(200)
  },
  15_000
)

// STA-18626: Multi-sample CPU timing across 12 large adversarial payloads needs extra budget in CI.
it('bounds nested audit bypasses, invalid link destinations, CJK URL floods, and multi-MB replies in parse and host Find', () => {
  const payload = '[a]('.repeat(100_000)
  const cases = [
    `-\t- foo\n\n        ${payload}`,
    `>\t  \`\`\`\n> ${payload}`,
    `- > \`\`\`\n  > \`\`\`\n  > ${payload}`,
    `${'- '.repeat(500)}${'[a]('.repeat(10_000)}`,
    `https://example.com/${'a。'.repeat(7_500)}`,
    `file://${'AV.VVx'.repeat(2_600)}`,
    `a](${'*x'.repeat(16_000)})`,
    `a](${'AV.VVx'.repeat(20_000)})`,
    `\`[\`](${'*x'.repeat(8_000)})`,
    `[x [a](b)](${'*x'.repeat(8_000)})`,
    `[a](\u0001${'*x'.repeat(8_000)})`,
    `<a title="[">](/${'*x'.repeat(250)}) `.repeat(45),
    `${`${'*'.repeat(500)}a `.repeat(15)}center${` a${'*'.repeat(500)}`.repeat(15)}`,
    fill('AV.VVx', 1_000_000)
  ]
  for (const source of cases) {
    const parseMs = fastestMilliseconds(() => void parser.parse(source))
    const findMs = fastestMilliseconds(() => void nativeChatFindText(source))
    expect(parseMs).toBeLessThanOrEqual(250)
    expect(findMs).toBeLessThanOrEqual(300)
  }
}, 25_000)

// STA-18626: Table row wrapping must unwrap on settlement so normal prose + tables scale linearly without stack overflow.
it('scales linearly across 2,000 normal paragraphs followed by a table', () => {
  const small = `${'The worker checks state.\n\n'.repeat(200)}| a |\n| - |\n| b |`
  const large = `${'The worker checks state.\n\n'.repeat(2_000)}| a |\n| - |\n| b |`
  parser.parse(large)
  const smallMs = fastestMilliseconds(() => void parser.parse(small))
  const largeMs = fastestMilliseconds(() => void parser.parse(large))
  expect(largeMs).toBeLessThanOrEqual(15 * smallMs)
  expect(largeMs).toBeLessThanOrEqual(150)
}, 15_000)
