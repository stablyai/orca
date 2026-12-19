import { expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

it.each([
  ['git clone git@github.com:stablyai/orca.git', []],
  ['scp deploy@host:/tmp/report.pdf .', []],
  ['ssh deploy@host:docs/readme.md', []],
  ['git+ssh://git@github.com:22/stablyai/orca.git', []],
  ['https://user:pass@example.com/org/repo', []],
  ['psql:/home/u/scripts/setup.sql:12: ERROR', ['/home/u/scripts/setup.sql']]
])('does not read remote targets in %s as local paths', (lineText, pathTexts) => {
  expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual(pathTexts)
})
