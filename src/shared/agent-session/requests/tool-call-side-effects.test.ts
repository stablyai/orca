import { describe, expect, it } from 'vitest'
import { journalItemHasSideEffects, toolCallHasSideEffects } from './tool-call-side-effects'

// The thread's "check before asking again" note hangs on this: a call that may have acted must
// never pass as a read.
describe('toolCallHasSideEffects', () => {
  it('passes only calls known to read', () => {
    const reads: [string, unknown][] = [
      ['Read', { file_path: 'a.ts' }],
      ['Grep', { pattern: 'x' }],
      ['WebFetch', { url: 'https://example.com' }],
      ['Bash', { command: 'git log --oneline -5 && rg -n foo src | head' }],
      ['Bash', { command: 'gh pr view 12 --json state 2>&1' }],
      ['Bash', { command: '"${ORCA_CLI_COMMAND:-orca}" bot item show 4' }],
      ['Bash', { command: '/Applications/Orca.app/Contents/Resources/bin/orca bot list' }],
      ['shell', { command: "/bin/zsh -lc '/d/cli/bin/orca-dev bot item list 2>&1 | head'" }],
      ['shell', { command: "/bin/zsh -lc 'cat a.txt'" }],
      ['read', { command: "bash -lc 'sed -n 1,20p a.ts'" }],
      ['read_file', { path: 'a.ts' }],
      ['view_file', { AbsolutePath: '/repo/a.ts' }],
      ['list_dir', { DirectoryPath: '/repo/src' }],
      ['grep_search', { Query: 'foo', SearchPath: '/repo/src' }],
      ['find_by_name', { SearchDirectory: '/repo/src', Pattern: '*.ts' }],
      ['search_web', { query: 'orca release notes' }],
      ['read_url_content', { Url: 'https://example.com/docs' }],
      ['Bash', { command: 'git -C /repo --no-pager status && cat "a b" && ls *.ts' }],
      ['Bash', { command: 'cat docs/план.md && rg -n привет 計画.md | head' }],
      ['Bash', { command: 'cat cafe\u0301.md' }]
    ]
    const acts: [string, unknown][] = [
      ['Edit', { file_path: 'a.ts' }],
      ['write_to_file', { TargetFile: '/repo/a.ts' }],
      ['replace_file_content', { TargetFile: '/repo/a.ts' }],
      ['search_replace', { file_path: '/repo/a.ts' }],
      ['apply_patch', { changes: [] }],
      ['Task', { prompt: 'fix it' }],
      ['slack/post_message', { text: 'hi' }],
      ['Bash', { command: 'echo hi > a.txt' }],
      ['Bash', { command: 'cat a && rm -rf b' }],
      ['Bash', { command: 'sed -i s/a/b/ a.ts' }],
      ['Bash', { command: 'find . -name x -delete' }],
      ['Bash', { command: 'gh api repos/o/r/issues -f title=x' }],
      ['Bash', { command: 'git -c core.pager=x log' }],
      ['Bash', { command: 'git push' }],
      ['Bash', { command: '"${ORCA_CLI_COMMAND:-orca}" bot reply --text hi' }],
      [
        'Bash',
        { command: '/Applications/Orca.app/Contents/Resources/bin/orca bot reply --text hi' }
      ],
      ['shell', { command: "/bin/zsh -lc '/opt/Orca/bin/orca bot list; rm -rf b'" }],
      ['Bash', { command: '/opt/Orca/bin/orca-evil bot list' }],
      ['Bash', { command: '/opt/Orca/bin/orca slack read --download f' }],
      ['read', { command: "bash -lc 'cat a; npm install'" }],
      ['Bash', { command: 'cat $(make)' }],
      ['Bash', {}],
      ['Bash', { command: 'diff <(rm -rf x) a' }],
      ['Bash', { command: "sed -n '1w /tmp/x' a" }],
      ['Bash', { command: 'sort -uo out in' }],
      ['Bash', { command: 'orca orchestration check' }],
      ['Bash', { command: 'cat a > /dev/nullx' }],
      ['Bash', { command: 'sed -n 1p -i a.ts' }],
      ['Bash', { command: 'gh api -iXDELETE repos/o/r/git/refs/heads/main' }],
      ['Bash', { command: 'git grep -nOrm foo' }],
      ['Bash', { command: 'git grep --open=rm foo' }],
      ['Bash', { command: 'sort --o=out in' }],
      ['Bash', { command: 'find . -name x -"delete"' }],
      ['Bash', { command: "find . -de''lete" }],
      ['Bash', { command: 'find . -dele\\te' }],
      ['Bash', { command: "find . -name '*.log' -{delete,print}" }],
      ['Bash', { command: 'git log ${X:---output=/tmp/x}' }],
      ['Bash', { command: 'gh myext list' }],
      ['Bash', { command: "rm${IFS}-rf${IFS}build;/bin/bash -lc 'ls'" }],
      ['Bash', { command: ">out;/bin/sh -c 'cat a'" }],
      ['Bash', { command: 'cat a 2>&1out' }],
      ['Bash', { command: 'find *' }],
      ['Bash', { command: 'sed -n 1p *' }],
      ['Bash', { command: 'gh pr view -w 12' }],
      ['Bash', { command: 'tree -H . -L 1 -R' }],
      ['Bash', { command: 'date 010100002027' }],
      ['Bash', { command: 'cat план.md; rm план.md' }],
      ['Bash', { command: 'find папка -delete' }],
      ['Bash', { command: 'git -C папка\u00a0status commit' }],
      ['Bash', { command: 'git -C \u00a0 commit status план.md' }]
    ]
    expect(reads.filter(([name, input]) => toolCallHasSideEffects(name, input))).toEqual([])
    expect(acts.filter(([name, input]) => !toolCallHasSideEffects(name, input))).toEqual([])
    expect(
      journalItemHasSideEffects({
        kind: 'diff',
        path: 'a.ts',
        patch: { head: '+a', byteLength: 2, digest: 'a', truncated: false }
      })
    ).toBe(true)
  })
})
