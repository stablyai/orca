import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  branchHasNoUnmergedChangesOnAnyTarget,
  branchHasNoUnmergedChangesWithLazyTargetRefresh,
  type GitBranchCleanupExec
} from './git-branch-cleanup'
import { GitCapabilityCache } from '../commands/git-capability-cache'
import { createUnlandedProofMemo, UnlandedBranchProofs } from './git-branch-unlanded-memo'
import { removeTree } from '../../file-write/windows-transient-lock-removal'
import { endSubprocessStdin } from '../../process-streams/subprocess-stdin-write'
import { DEFAULT_GIT_MAX_BUFFER } from '../../../main/git/command-runner/git-exec-options'

const execFileAsync = promisify(execFile)

describe('branch cleanup with real Git', () => {
  let root = ''
  let remote = ''

  const git = (cwd: string, args: string[]) =>
    execFileAsync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd })
  const commit = async (cwd: string, name: string) => {
    await writeFile(join(cwd, name), name)
    await git(cwd, ['add', name])
    await git(cwd, ['commit', '-qm', name])
  }

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-branch-cleanup-')))
    remote = join(root, 'remote')
    await mkdir(remote)
    await git(remote, ['init', '-q'])
    await git(remote, ['config', 'user.name', 'Orca Test'])
    await git(remote, ['config', 'user.email', 'orca@example.invalid'])
    await git(remote, ['config', 'gc.auto', '0'])
    await commit(remote, 'base')
    await git(remote, ['branch', '-M', 'main'])
  })

  afterEach(async () => {
    await removeTree(root)
  })

  // patch-id reads its diff from stdin; a conflicted merge-tree still reports its stdout.
  // The main-process runner's byte bound, not Node's 1 MiB execFile default.
  const runGit: GitBranchCleanupExec = (args, options) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        args,
        {
          cwd: remote,
          encoding: options?.encoding ?? 'utf8',
          maxBuffer: DEFAULT_GIT_MAX_BUFFER
        },
        (error, stdout) => (error ? reject(Object.assign(error, { stdout })) : resolve({ stdout }))
      )
      endSubprocessStdin(child.stdin, options?.stdin ?? '')
    })

  // Git before 2.38 has no merge-tree --write-tree, so cherry-mark twins plus the exact-diff check is the only proof.
  const runGitWithoutMergeTree: GitBranchCleanupExec = (args, options) =>
    args.includes('merge-tree')
      ? Promise.reject(new Error("error: unknown option `write-tree'"))
      : runGit(args, options)
  const proveWithoutMergeTree = () =>
    branchHasNoUnmergedChangesOnAnyTarget(
      runGitWithoutMergeTree,
      'feature',
      ['refs/heads/main'],
      new GitCapabilityCache()
    )
  const commitFile = async (name: string, content: string | Buffer, message: string) => {
    await writeFile(join(remote, name), content)
    await git(remote, ['add', name])
    await git(remote, ['commit', '-qm', message])
  }
  // Latin-1 writes one byte per char, so tests can commit content that is not valid UTF-8.
  const commitLines = (lines: string[], message: string) =>
    commitFile('lines.txt', Buffer.from(`${lines.join('\n')}\n`, 'latin1'), message)
  const pick = (commitish: string) => git(remote, ['cherry-pick', '--allow-empty', commitish])
  const tenLines = Array.from({ length: 10 }, (_, index) => `line ${index}`)
  const edit = (changes: Record<number, string>) => tenLines.map((line, at) => changes[at] ?? line)

  it.each([
    [
      'keeps a branch whose only match differs by a space between context lines',
      false,
      async () => {
        await commitLines(edit({ 5: 'call(a, b)' }), 'feature call')
        await git(remote, ['checkout', '-q', 'main'])
        await commitLines(edit({ 5: 'call(a,b)' }), 'main call')
      }
    ],
    [
      'deletes a rebase-merged branch',
      true,
      async () => {
        await commitLines(edit({ 1: 'one' }), 'one')
        await commitLines(edit({ 1: 'two' }), 'two')
        await git(remote, ['checkout', '-q', 'main'])
        await commit(remote, 'main-only')
        await git(remote, ['checkout', '-qb', 'rebased', 'feature'])
        await git(remote, ['rebase', '-q', 'main'])
        await git(remote, ['checkout', '-q', 'main'])
        await git(remote, ['merge', '-q', '--ff-only', 'rebased'])
      }
    ],
    [
      'deletes a branch whose commits main picked in reverse order between its own',
      true,
      async () => {
        await commitLines(edit({ 1: 'one' }), 'one')
        await commitLines(edit({ 1: 'one', 5: 'two' }), 'two')
        await git(remote, ['checkout', '-q', 'main'])
        await pick('feature')
        await commitLines(edit({ 5: 'two', 9: 'main' }), 'main between')
        await pick('feature~1')
        await commit(remote, 'main-after')
      }
    ],
    [
      'deletes a cherry-picked branch whose lines main edited afterwards',
      true,
      async () => {
        await commitLines(edit({ 1: 'feature' }), 'feature')
        await git(remote, ['checkout', '-q', 'main'])
        await pick('feature')
        await commitLines(edit({ 1: 'main' }), 'main edit')
      }
    ],
    [
      'deletes a picked branch whose debug file it added and removed again',
      true,
      async () => {
        await commitLines(edit({ 1: 'feature' }), 'feature')
        await commitFile('debug.txt', 'debug\n', 'add debug')
        await git(remote, ['rm', '-q', 'debug.txt'])
        await git(remote, ['commit', '-qm', 'remove debug'])
        await git(remote, ['checkout', '-q', 'main'])
        await commit(remote, 'main-only')
        await pick('feature~2')
        await pick('feature~1')
        await pick('feature')
        await commitLines(edit({ 1: 'main' }), 'main edit')
      }
    ],
    [
      'deletes a picked branch that has an empty commit',
      true,
      async () => {
        await commitLines(edit({ 1: 'feature' }), 'feature')
        await git(remote, ['commit', '-q', '--allow-empty', '-m', 'empty'])
        await git(remote, ['checkout', '-q', 'main'])
        await commit(remote, 'main-only')
        await pick('feature~1')
        await pick('feature')
        await commitLines(edit({ 1: 'main' }), 'main edit')
      }
    ],
    [
      'deletes a picked branch whose context main reformatted first',
      true,
      async () => {
        await commitLines(edit({ 5: 'feature' }), 'feature')
        await git(remote, ['checkout', '-q', 'main'])
        await commitLines(edit({ 3: 'line  3' }), 'main reformat')
        await pick('feature')
      }
    ],
    [
      'deletes a picked branch near a main edit when diff.context widens hunks',
      true,
      async () => {
        await git(remote, ['config', 'diff.context', '10'])
        await commitLines(edit({ 1: 'feature' }), 'feature')
        await git(remote, ['checkout', '-q', 'main'])
        await commitLines(edit({ 7: 'main' }), 'main nearby')
        await pick('feature')
      }
    ],
    [
      'keeps a reapplied branch whose target picked the change and its revert',
      false,
      async () => {
        await commitLines(edit({ 1: 'feature' }), 'feature')
        await git(remote, ['revert', '--no-edit', 'HEAD'])
        await git(remote, ['revert', '--no-edit', 'HEAD'])
        await git(remote, ['checkout', '-q', 'main'])
        await commit(remote, 'main-only')
        await pick('feature~2')
        await pick('feature~1')
      }
    ]
  ])('%s', async (_label, landed, build) => {
    await commitLines(tenLines, 'lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await build()

    await expect(proveWithoutMergeTree()).resolves.toBe(landed)
  })

  it('keeps a branch whose only match differs by a space when merge-tree is available', async () => {
    await commitLines(tenLines, 'lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(['name = "A B"'], 'feature name')
    await git(remote, ['checkout', '-q', 'main'])
    await commitLines(['name = "AB"'], 'main name')

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(false)
  })

  it.each([
    ['keeps a branch whose edit a merge driver would drop', false, runGit],
    ['still finds a squashed branch when its file has a merge driver', true, runGit],
    [
      'keeps a branch when the merge drivers cannot be read',
      false,
      ((args, options) =>
        args[0] === 'config'
          ? Promise.reject(new Error('git timed out.'))
          : runGit(args, options)) satisfies GitBranchCleanupExec
    ]
  ])('%s', async (_label, squashed, proofGit) => {
    await writeFile(join(remote, '.gitattributes'), 'lines.txt merge=ours')
    await git(remote, ['add', '.gitattributes'])
    await commitLines(tenLines, 'lines')
    await git(remote, ['config', 'merge.ours.driver', 'true'])
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(['branch', ...tenLines.slice(1)], 'branch edit')
    await git(remote, ['checkout', '-q', 'main'])
    const landed = squashed ? ['branch', ...tenLines.slice(1)] : tenLines
    if (squashed) {
      await commitLines(landed, 'squash')
    }
    await commitLines([...landed.slice(0, -1), 'main'], 'main edit')

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        proofGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(squashed)
  })

  it.each([
    ['keeps a branch whose removed line merge=union puts back', false],
    ['still finds a squashed branch when merge=union kept entries from both sides', true]
  ])('%s', async (_label, squashed) => {
    await writeFile(join(remote, '.gitattributes'), 'lines.txt merge=union')
    await git(remote, ['add', '.gitattributes'])
    await commitLines(['# Changelog', 'login'], 'changelog')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(squashed ? ['# Changelog', 'login', 'search'] : ['# Changelog'], 'feature')
    await git(remote, ['checkout', '-q', 'main'])
    await commitLines(['# Changelog', 'login', 'logout'], 'main entry')
    if (squashed) {
      await git(remote, ['merge', '-q', '--squash', 'feature'])
      await git(remote, ['commit', '-qm', 'squash feature'])
    }

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(squashed)
  })

  // Lines 3 and 10 start equal and their hunks have the same shape, so only context tells their diffs apart.
  it.each([
    [
      'keeps a branch whose two commits match one target diff',
      ['same', 'same'],
      ['x = "A B"', 'x = "A B"'],
      ['x = "AB"', 'x = "A B"']
    ],
    [
      'keeps a branch whose commits match the diffs of the other twins',
      ['above', 'below'],
      ['x = "A B"', 'x = "AB"'],
      ['x = "AB"', 'x = "A B"']
    ],
    [
      'keeps a branch whose non-UTF-8 context matches the other twins only after decoding',
      ['\u00e9', '\u00e8'],
      ['x = "A B"', 'x = "AB"'],
      ['x = "AB"', 'x = "A B"']
    ]
  ])(
    '%s',
    async (
      _label,
      [upperContext = '', lowerContext = ''],
      [branchThird = '', branchTenth = ''],
      [mainThird = '', mainTenth = '']
    ) => {
      const twinLines = (third: string, tenth: string) =>
        Array.from({ length: 14 }, (_, at) =>
          at === 3 ? third : at === 10 ? tenth : at < 7 ? upperContext : lowerContext
        )
      await commitLines(twinLines('x = 1', 'x = 1'), 'lines')
      await git(remote, ['checkout', '-qb', 'feature'])
      await commitLines(twinLines(branchThird, 'x = 1'), 'feature third')
      await commitLines(twinLines(branchThird, branchTenth), 'feature tenth')
      await git(remote, ['checkout', '-q', 'main'])
      await commitLines(twinLines(mainThird, 'x = 1'), 'main third')
      await commitLines(twinLines(mainThird, mainTenth), 'main tenth')

      await expect(proveWithoutMergeTree()).resolves.toBe(false)
    }
  )

  it('keeps a branch whose edit main made only at another place with the same surrounding lines', async () => {
    const block = (label: string, changed: string) => [label, 'a', 'b', 'c', changed, 'd', 'e', 'f']
    const blocks = (first: string, second: string) => [
      ...block('first', first),
      ...block('second', second)
    ]
    await commitLines(blocks('old', 'old'), 'lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(blocks('NEW', 'old'), 'feature edits the first block')
    await git(remote, ['checkout', '-q', 'main'])
    await commitLines(blocks('old', 'NEW'), 'main edits the second block')

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(false)
  })

  it.each([
    ['proves a squash-merged branch that merged main and whose lines main rewrote', true],
    ['preserves the same branch when main never squashed it', false]
  ])('%s', async (_label, squashed) => {
    const writeLines = (last: string) => writeFile(join(remote, 'lines.txt'), `a\nb\nc\n${last}\n`)
    await writeLines('d')
    await git(remote, ['add', 'lines.txt'])
    await git(remote, ['commit', '-qm', 'lines'])
    await git(remote, ['checkout', '-qb', 'feature'])
    await writeLines('feature')
    await git(remote, ['commit', '-qam', 'feature edit'])
    await git(remote, ['checkout', '-q', 'main'])
    await commit(remote, 'main-only')
    await git(remote, ['checkout', '-q', 'feature'])
    await git(remote, ['merge', '-q', '--no-edit', 'main'])
    await git(remote, ['checkout', '-q', 'main'])
    if (squashed) {
      await git(remote, ['merge', '-q', '--squash', 'feature'])
      await git(remote, ['commit', '-qm', 'squash feature'])
    }
    // A later edit to the same line makes a plain merge conflict, leaving only the patch-id search.
    await writeLines('main')
    await git(remote, ['commit', '-qam', 'main edit'])
    for (let index = 0; index < 3; index += 1) {
      await commit(remote, `after-${index}`)
    }

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(squashed)
  })

  it('preserves an undo even when its net patch already landed and the target rewrote the undone line', async () => {
    await commitLines(tenLines, 'base lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(edit({ 1: 'work' }), 'work')
    await git(remote, ['checkout', '-q', 'main'])
    await commit(remote, 'upstream')
    await git(remote, ['checkout', '-q', 'feature'])
    await git(remote, ['merge', '-q', '--no-edit', 'main'])
    await commitLines(edit({ 1: 'work', 6: 'debug' }), 'debug')
    await git(remote, ['checkout', '-q', 'main'])
    await pick('feature~2')
    await pick('feature')
    await commitLines(edit({ 1: 'work', 6: 'rewrite' }), 'rewrite')
    await git(remote, ['checkout', '-q', 'feature'])
    await git(remote, ['revert', '--no-edit', 'HEAD'])

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(false)
  })

  it('keeps a partial undo on a path renamed upstream before the squash', async () => {
    const path = 'renamed[1].txt'
    await commitLines(tenLines, 'base lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(edit({ 1: 'work', 6: 'debug' }), 'feature')
    await git(remote, ['checkout', '-q', 'main'])
    await git(remote, ['mv', 'lines.txt', path])
    await git(remote, ['commit', '-qm', 'rename'])
    await git(remote, ['checkout', '-q', 'feature'])
    await git(remote, ['merge', '-q', '--no-edit', 'main'])
    await git(remote, ['checkout', '-q', 'main'])
    await git(remote, ['merge', '-q', '--squash', 'feature'])
    await git(remote, ['commit', '-qm', 'squashed'])
    await git(remote, ['checkout', '-q', 'feature'])
    await commitFile(path, `${edit({ 1: 'work' }).join('\n')}\n`, 'remove debug')

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(false)
  })

  it('keeps a branch whose merge commit adds a file when the merge count cannot be read', async () => {
    await git(remote, ['checkout', '-qb', 'feature'])
    await commit(remote, 'feature')
    await git(remote, ['checkout', '-q', 'main'])
    await commit(remote, 'main-only')
    await git(remote, ['cherry-pick', 'feature'])
    await git(remote, ['checkout', '-q', 'feature'])
    await git(remote, ['merge', '-q', '--no-commit', '--no-ff', 'main~1'])
    await commit(remote, 'merge-only')
    const runGitWithoutMergeCount: GitBranchCleanupExec = (args, options) =>
      args.includes('--merges')
        ? Promise.reject(Object.assign(new Error('fatal: unable to read'), { code: 128 }))
        : runGit(args, options)

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGitWithoutMergeCount,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(false)
  })

  it('never remembers a "not landed" that a failed read produced', async () => {
    await git(remote, ['checkout', '-qb', 'feature'])
    await commit(remote, 'feature')
    await git(remote, ['checkout', '-q', 'main'])
    await git(remote, ['merge', '-q', '--squash', 'feature'])
    await git(remote, ['commit', '-qm', 'squash feature'])
    const capabilities = new GitCapabilityCache()
    capabilities.rememberSupported('merge-tree-write-tree')
    const proofs = new UnlandedBranchProofs()
    const prove = (exec: GitBranchCleanupExec) =>
      branchHasNoUnmergedChangesOnAnyTarget(
        exec,
        'feature',
        ['refs/heads/main'],
        capabilities,
        createUnlandedProofMemo({
          proofs,
          scope: 'repo',
          rereadScope: async () => 'repo',
          runGit: exec,
          capabilities
        })
      )
    const failingGit: GitBranchCleanupExec = (args, options) =>
      args[0] === 'rev-parse'
        ? runGit(args, options)
        : Promise.reject(Object.assign(new Error('fatal: unable to read'), { code: 128 }))

    await expect(prove(failingGit)).resolves.toBe(false)
    await expect(prove(runGit)).resolves.toBe(true)
  })

  it('bypasses a cached negative proof when a replacement ref changes history between passes with unchanged OIDs', async () => {
    const baseOid = (await git(remote, ['rev-parse', 'HEAD'])).stdout.trim()
    await git(remote, ['checkout', '-qb', 'feature'])
    await commit(remote, 'feature')
    const featureOid = (await git(remote, ['rev-parse', 'HEAD'])).stdout.trim()
    await git(remote, ['checkout', '-q', 'main'])
    await commit(remote, 'main-only')
    const mainOid = (await git(remote, ['rev-parse', 'HEAD'])).stdout.trim()
    const mergedTree = (
      await git(remote, ['merge-tree', '--write-tree', mainOid, featureOid])
    ).stdout.trim()
    const replacementMainOid = (
      await git(remote, [
        'commit-tree',
        mergedTree,
        '-p',
        baseOid,
        '-p',
        featureOid,
        '-m',
        'replace main with merge of feature'
      ])
    ).stdout.trim()

    // Point a remote-tracking target at the exact same main OID via a local bare origin.
    const origin = join(root, 'origin.git')
    await git(root, ['init', '-q', '--bare', origin])
    await git(remote, ['remote', 'add', 'origin', origin])
    await git(remote, ['push', '-q', 'origin', 'main'])

    const capabilities = new GitCapabilityCache()
    capabilities.rememberSupported('merge-tree-write-tree')
    const proofs = new UnlandedBranchProofs()
    let currentScope: string | null = 'initial-scope'
    let injectedReplace = false
    const runGitInjectingReplaceOnFetch: GitBranchCleanupExec = async (args, options) => {
      const result = await runGit(args, options)
      if (args.includes('fetch')) {
        await git(remote, ['replace', mainOid, replacementMainOid])
        currentScope = null
        injectedReplace = true
      }
      return result
    }

    const memo = createUnlandedProofMemo({
      proofs,
      scope: 'initial-scope',
      rereadScope: async () => currentScope,
      runGit: runGitInjectingReplaceOnFetch,
      capabilities
    })

    await expect(
      branchHasNoUnmergedChangesWithLazyTargetRefresh(
        runGitInjectingReplaceOnFetch,
        'feature',
        ['HEAD', 'refs/remotes/origin/main'],
        capabilities,
        memo
      )
    ).resolves.toBe(true)
    expect(injectedReplace).toBe(true)
  })

  it('deletes a squash-merged branch with more than twelve merges of the target', async () => {
    const sixty = Array.from({ length: 60 }, (_, index) => `line ${index}`)
    const editLine = (index: number, value: string) =>
      sixty.map((line, at) => (at === index ? value : line))
    await commitLines(sixty, 'base lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitFile('feature.txt', 'work', 'feature work')
    for (let index = 0; index < 13; index += 1) {
      await git(remote, ['checkout', '-q', 'main'])
      await commitLines(editLine(index, `main-${index}`), `main edit ${index}`)
      await git(remote, ['checkout', '-q', 'feature'])
      await git(remote, ['merge', '-q', '--no-edit', 'main'])
    }
    await git(remote, ['checkout', '-q', 'main'])
    await git(remote, ['merge', '-q', '--squash', 'feature'])
    await git(remote, ['commit', '-qm', 'feature (squash)'])

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(true)
  })



  it('deletes a squash-merged branch with a hand-resolved target merge', async () => {
    const { stdout: version } = await execFileAsync('git', ['--version'])
    const [, major = '0', minor = '0'] = /(\d+)\.(\d+)/.exec(version) ?? []
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 40)) {
      return
    }
    const sixty = Array.from({ length: 60 }, (_, index) => `line ${index}`)
    const editLines = (changes: Record<number, string>) =>
      sixty.map((line, at) => changes[at] ?? line)
    await commitLines(sixty, 'base lines')
    await git(remote, ['checkout', '-qb', 'feature'])
    await commitLines(editLines({ 5: 'branch' }), 'feature work')
    await git(remote, ['checkout', '-q', 'main'])
    await commitLines(editLines({ 5: 'main', 40: 'main v1' }), 'main edits lines 5 and 40')
    await git(remote, ['checkout', '-q', 'feature'])
    await expect(git(remote, ['merge', '-q', '--no-edit', 'main'])).rejects.toThrow()
    await commitLines(
      editLines({ 5: 'main and branch', 40: 'main v1' }),
      'Merge main (line 5 resolved by hand)'
    )
    await git(remote, ['checkout', '-q', 'main'])
    await git(remote, ['merge', '-q', '--squash', 'feature'])
    await git(remote, ['commit', '-qm', 'feature (squash)'])
    await commitLines(
      editLines({ 5: 'main and branch', 40: 'main v2' }),
      'main edits line 40 again'
    )
    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(true)
  })
})
