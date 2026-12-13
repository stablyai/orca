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
  const runGit: GitBranchCleanupExec = (args, options) =>
    new Promise((resolve, reject) => {
      const child = execFile('git', args, { cwd: remote }, (error, stdout) =>
        error ? reject(Object.assign(error, { stdout })) : resolve({ stdout })
      )
      endSubprocessStdin(child.stdin, options?.stdin ?? '')
    })

  it('preserves a branch when the target patch differs only by a space in a string literal', async () => {
    await git(remote, ['checkout', '-qb', 'feature'])
    await writeFile(join(remote, 'base'), 'name = "A B"\n')
    await git(remote, ['commit', '-qam', 'feature name'])
    await git(remote, ['checkout', '-q', 'main'])
    await writeFile(join(remote, 'base'), 'name = "AB"\n')
    await git(remote, ['commit', '-qam', 'main name'])
    await commit(remote, 'main-only')

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGit,
        'feature',
        ['refs/heads/main'],
        new GitCapabilityCache()
      )
    ).resolves.toBe(false)
  })

  it('proves a squash of new and edited files after main adds a sibling', async () => {
    await mkdir(join(remote, 'dir'))
    await commit(remote, 'dir/edited')
    await git(remote, ['checkout', '-qb', 'feature'])
    await writeFile(join(remote, 'dir/edited'), 'feature')
    await commit(remote, 'dir/added')
    await git(remote, ['commit', '-qam', 'feature edit'])
    await git(remote, ['checkout', '-q', 'main'])
    await git(remote, ['merge', '-q', '--squash', 'feature'])
    await git(remote, ['commit', '-qm', 'squash feature'])
    await commit(remote, 'dir/main-only')
    const capabilities = new GitCapabilityCache()
    capabilities.rememberSupported('merge-tree-write-tree')
    let readWitness = false
    const runGitWithWitness: GitBranchCleanupExec = (args, options) => {
      readWitness ||= args[0] === 'ls-tree'
      return runGit(args, options)
    }

    await expect(
      branchHasNoUnmergedChangesOnAnyTarget(
        runGitWithWitness,
        'feature',
        ['refs/heads/main'],
        capabilities
      )
    ).resolves.toBe(true)
    expect(readWitness).toBe(true)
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
})
