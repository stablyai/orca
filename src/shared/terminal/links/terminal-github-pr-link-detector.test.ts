import { expect, it } from 'vitest'
import { createTerminalGitHubPRLinkDetector } from './terminal-github-pr-link-detector'

const earlierWebLink = 'Docs \x1b]8;;https://example.com/docs\x1b\\docs\x1b]8;;\x1b\\ then '
const pullRequestLink = '\x1b]8;;https://github.com/o/r/pull/42\x1b\\PR #42\x1b]8;;\x1b\\\n'

it.each([
  'Opened \x1b]8;id=pr42;https://github.com/o/r/pull/42\x1b\\PR #42\x1b]8;;\x1b\\\n',
  'Opened \x1b]8;;https://github.com/o/r/pull/42\x07PR #42\x1b]8;;\x07\n',
  'https://github.com/o/r/\x1b[0m\x1b[1m\x1b[31mpull\x1b[0m/42\n',
  earlierWebLink + pullRequestLink,
  `Log https://example.com/log ${'.'.repeat(600)}\n${earlierWebLink}${pullRequestLink}`,
  `Log https://example.com/log ${'.'.repeat(600)} then https://github.com/o/r/pull/42 ok\n`,
  'Opened _https://github.com/o/r/pull/42_ ok\n',
  'Opened __https://github.com/o/r/pull/42__ ok\n',
  `Log ${'.'.repeat(600)}\nOpened _https://github.com/o/r/pull/42_ ok\n`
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
