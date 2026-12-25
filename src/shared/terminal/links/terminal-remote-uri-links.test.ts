import { expect, it } from 'vitest'
import { extractTerminalFileLinkReadings, extractTerminalFileLinks } from './terminal-links'

it.each([
  ['git clone git@github.com:stablyai/orca.git', []],
  ['scp deploy@host:/tmp/report.pdf .', []],
  ["scp deploy@host:'/etc/hosts' .", []],
  ['rsync -av deploy@host:"/var/log/app.log" ./app.log', ['./app.log']],
  ['ssh deploy@host:docs/readme.md', []],
  ['scp deploy@my_host:docs/readme.md src/a.ts', ['src/a.ts']],
  ['scp deploy@[2001:db8::1]:docs/readme.md .', []],
  ['scp "deploy@host:my dir/a.ts" src/a.ts', ['src/a.ts']],
  ['scp "deploy@host:docs/my report.pdf" .', []],
  ['scp "deploy@host:my report.pdf" .', []],
  ['scp "deploy@host:/tmp/it\'s.txt" ./local.ts "it\'s-here"', ['./local.ts']],
  ['scp deploy@host:"/tmp/a\\"b.txt" ./local.ts "./dest/"', ['./local.ts']],
  ["scp deploy@host:/tmp/it\\'s.txt ./local.ts './dest/'", ['./local.ts']],
  [
    'echo "run \\"foo\\" && scp deploy@host:\'/etc/hosts\' src/a.ts" > /tmp/out.log && echo "done"',
    ['src/a.ts', '/tmp/out.log']
  ],
  ['echo \\"; scp "deploy@host:my report.pdf" ./local.ts', ['./local.ts']],
  ["echo \\'; scp 'deploy@host:my report.pdf' ./local.ts", ['./local.ts']],
  ['echo https://example.com/\\"; scp "deploy@host:my report.pdf" ./local.ts', ['./local.ts']],
  ['sh -c "scp \\"deploy@host:my dir/it\'s.txt\\" ./local.ts"', ['./local.ts']],
  ['sh -c \'scp ./local.ts deploy@host:"/tmp/report.pdf"#\'', ['./local.ts']],
  ['sh -c "scp ./local.ts deploy@host:\'/tmp/report.pdf\'#"', ['./local.ts']],
  ['git+ssh://git@github.com:22/stablyai/orca.git', []],
  ['https://user:pass@example.com/org/repo', []],
  ['psql:/home/u/scripts/setup.sql:12: ERROR', ['/home/u/scripts/setup.sql']],
  ['user@host:/work/app$ cat src/a.ts', ['/work/app', 'src/a.ts']],
  ['user@host:~/proj$', ['~/proj']],
  ['user@host:~/proj (main)$ ls', ['~/proj']],
  ['root@host:/etc# ', ['/etc']],
  ['user@host:~/proj> ls', ['~/proj']],
  ['user@host:~/proj % ls', ['~/proj']],
  ['user@host:/work/app ❯ ls', ['/work/app']],
  ['user@host:~/proj', ['~/proj']],
  ['user@host:~/proj main $ scp deploy@host:docs/readme.md .', ['~/proj']],
  ['user@host:~/proj (main)', ['~/proj']],
  ['[12:30:01] user@host:~/proj', ['~/proj']],
  ['(base) (venv) user@host:~/proj main $ ls', ['~/proj']],
  ['┌─[user@host:~/proj]', ['~/proj']],
  ['┌─(venv)─[user@host:~/proj]', ['~/proj']],
  ['$ scp deploy@host:/tmp/a.ts .', []],
  ['"bob@x.com: see src/a.ts"', ['src/a.ts']],
  ['pkg@workspace:packages/pkg', ['packages/pkg']],
  ['typescript@patch:typescript@npm%3A5.0#./.yarn/patches/x.patch', ['./.yarn/patches/x.patch']],
  ['getty@.service:40:ExecStart=/sbin/agetty -o', ['/sbin/agetty']],
  ['system/foo@bar.service:ExecStart=/usr/bin/x', ['system/foo@bar.service', '/usr/bin/x']]
])('reads only local paths in %s', (lineText, pathTexts) => {
  expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual(pathTexts)
})

it('does not guess quoted remote targets as local spaced paths', () => {
  expect(extractTerminalFileLinkReadings('scp "deploy@host:docs/my report.pdf" .').guesses).toEqual(
    []
  )
  expect(extractTerminalFileLinkReadings('scp deploy@host:"my dir/report.pdf" .').guesses).toEqual(
    []
  )
  expect(extractTerminalFileLinkReadings('scp /tmp/a deploy@host:"my dir/b.pdf"').guesses).toEqual(
    []
  )
})

it('still guesses a spaced local name that ends in an @ word and a line number', () => {
  expect(
    extractTerminalFileLinkReadings('docs/my icon@2x.svg:12').guesses.map((link) => link.pathText)
  ).toEqual(['docs/my icon@2x.svg'])
})
