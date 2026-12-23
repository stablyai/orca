import { expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

it.each([
  ['git clone git@github.com:stablyai/orca.git', []],
  ['scp deploy@host:/tmp/report.pdf .', []],
  ['ssh deploy@host:docs/readme.md', []],
  ['scp deploy@my_host:docs/readme.md src/a.ts', ['src/a.ts']],
  ['scp deploy@[2001:db8::1]:docs/readme.md .', []],
  ['scp "deploy@host:my dir/a.ts" src/a.ts', ['src/a.ts']],
  ['git+ssh://git@github.com:22/stablyai/orca.git', []],
  ['https://user:pass@example.com/org/repo', []],
  ['psql:/home/u/scripts/setup.sql:12: ERROR', ['/home/u/scripts/setup.sql']],
  ['user@host:/work/app$ cat src/a.ts', ['/work/app', 'src/a.ts']],
  ['user@host:~/proj$', ['~/proj']],
  ['user@host:~/proj (main)$ ls', ['~/proj']],
  ['root@host:/etc# ', ['/etc']],
  ['user@host:~/proj> ls', ['~/proj']],
  ['user@host:~/proj % ls', ['~/proj']],
  ['pkg@workspace:packages/pkg', ['packages/pkg']]
])('reads only local paths in %s', (lineText, pathTexts) => {
  expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual(pathTexts)
})
