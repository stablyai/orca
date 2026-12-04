import { expect, it } from 'vitest'
import { createTerminalGitHubPRLinkDetector } from './terminal-github-pr-link-detector'

it.each([
  'Opened https://github.com/o/r/pull/5: ready for review\n',
  'Opened https://github.com/o/r/pull/5!\n',
  'Opened https://github.com/o/r/pull/5?\n',
  'Opened `https://github.com/o/r/pull/5` for review\n',
  'Opened **https://github.com/o/r/pull/5** for review\n'
])('finds the pull request in %j', (output) => {
  const detect = createTerminalGitHubPRLinkDetector()

  expect(detect(output).map((link) => link.url)).toEqual(['https://github.com/o/r/pull/5'])
})
