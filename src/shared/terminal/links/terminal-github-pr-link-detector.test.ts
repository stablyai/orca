import { expect, it } from 'vitest'
import { createTerminalGitHubPRLinkDetector } from './terminal-github-pr-link-detector'

it.each([
  'Opened https://github.com/o/r/pull/5: ready for review\n',
  'Opened https://github.com/o/r/pull/5!\n',
  'Opened https://github.com/o/r/pull/5?\n',
  'Opened `https://github.com/o/r/pull/5` for review\n',
  'Opened **https://github.com/o/r/pull/5** for review\n',
  'Opened \x1b]8;;https://github.com/o/r/pull/5\x1b\\https://github.com/o/r/pull/5\x1b]8;;\x1b\\\n',
  'Opened \x1b]8;id=pr5;https://github.com/o/r/pull/5\x1b\\\x1b[34m#5\x1b[0m\x1b]8;;\x1b\\\n'
])('finds the pull request in %j', (output) => {
  const detect = createTerminalGitHubPRLinkDetector()

  expect(detect(output).map((link) => link.url)).toEqual(['https://github.com/o/r/pull/5'])
})

it.each([
  '已创建 https://github.com/o/r/pull/5。',
  '已创建 https://github.com/o/r/pull/5，请查看',
  'PR：https://github.com/o/r/pull/5（已合并）',
  '「https://github.com/o/r/pull/5」を確認',
  'see https://github.com/o/r/pull/5” now',
  'see https://github.com/o/r/pull/5…',
  'see https://github.com/o/r/pull/5、次',
  'see https://github.com/o/r/pull/5：ok'
])('stops the pull request url before non-ASCII prose punctuation in %j', (output) => {
  const detect = createTerminalGitHubPRLinkDetector()

  expect(detect(output).map((link) => link.url)).toEqual(['https://github.com/o/r/pull/5'])
})

const earlierWebLink = 'Docs \x1b]8;;https://example.com/docs\x1b\\docs\x1b]8;;\x1b\\ then '
const pullRequestLink = '\x1b]8;;https://github.com/o/r/pull/42\x1b\\PR #42\x1b]8;;\x1b\\\n'

it.each([
  'Opened \x1b]8;id=pr42;https://github.com/o/r/pull/42\x1b\\PR #42\x1b]8;;\x1b\\\n',
  'Opened \x1b]8;;https://github.com/o/r/pull/42\x07PR #42\x1b]8;;\x07\n',
  earlierWebLink + pullRequestLink,
  `Log https://example.com/log ${'.'.repeat(600)}\n${earlierWebLink}${pullRequestLink}`,
  `Log https://example.com/log ${'.'.repeat(600)} then https://github.com/o/r/pull/42 ok\n`
])('detects the pull request link at every chunk split of %j', (output) => {
  for (let split = 0; split <= output.length; split += 1) {
    const detect = createTerminalGitHubPRLinkDetector()
    const links = [...detect(output.slice(0, split)), ...detect(output.slice(split))]

    expect(links.map((link) => link.url)).toEqual(['https://github.com/o/r/pull/42'])
  }
})

it('still rejects pull request URLs interrupted by cursor escape sequences', () => {
  const detect = createTerminalGitHubPRLinkDetector()

  expect(detect('https://github.com/o/r/pull/1\x1b[1D2\n')).toEqual([])
})
