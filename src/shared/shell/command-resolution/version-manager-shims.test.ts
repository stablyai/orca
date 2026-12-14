import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearVersionManagerShimCache,
  hasVersionManagerShimDirectory,
  isActiveVersionManagerShimCandidate,
  NO_SHIM_AUTO_INSTALL_ENV,
  type ShimProbeRunner
} from './version-manager-shims'
import { findCommandsOnLocalPath } from '../../../main/ipc/command-path/command-path-resolver'
import { resolveAgainAfterRefreshOnMissingProgram } from '../../../main/native-chat/agent-launch/structured-agent-command-resolution'

const tempDirs: string[] = []
const makeTempDir = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-shims-test-'))
  tempDirs.push(dir)
  return dir
}
const writeExec = async (filePath: string, content = '#!/bin/sh\nexit 0\n') => {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  await chmod(filePath, 0o755)
}

afterEach(async () => {
  clearVersionManagerShimCache()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('version-manager-shims', () => {
  it('skips ordinary paths and manager-shaped ordinary executables with zero spawns', async () => {
    const home = await makeTempDir()
    const ordinary = path.join(home, 'bin', 'claude')
    const miseDir = path.join(home, '.local', 'share', 'mise', 'shims')
    const ordinaryInShimDir = path.join(miseDir, 'claude')
    await writeExec(ordinary)
    await writeExec(ordinaryInShimDir, '#!/bin/sh\necho real-script\n')
    const runner = vi.fn<ShimProbeRunner>()
    const env = { HOME: home, PATH: `${path.join(home, 'bin')}:${miseDir}` }
    expect(await isActiveVersionManagerShimCandidate(ordinary, { env, cwd: home, runner })).toBe(
      true
    )
    expect(
      await isActiveVersionManagerShimCandidate(ordinaryInShimDir, { env, cwd: home, runner })
    ).toBe(true)
    expect(runner).not.toHaveBeenCalled()
  })

  it('batches mise shims once, caches warm hits, invalidates on clear, and handles fallback/older mise', async () => {
    const home = await makeTempDir()
    const binDir = path.join(home, 'bin')
    const miseBin = path.join(binDir, 'mise')
    const shimsDir = path.join(home, '.local', 'share', 'mise', 'shims')
    const activeDir = path.join(home, 'active-tools')
    await writeExec(miseBin)
    await writeExec(path.join(activeDir, 'codex'))
    await mkdir(shimsDir, { recursive: true })
    for (const cmd of ['codex', 'agy', 'claude', 'grok']) {
      await symlink(miseBin, path.join(shimsDir, cmd))
    }
    let activeList = 'codex\nagy\n'
    const runner = vi.fn<ShimProbeRunner>(async (spec) => {
      expect(spec.env.MISE_AUTO_INSTALL).toBe(NO_SHIM_AUTO_INSTALL_ENV.MISE_AUTO_INSTALL)
      expect(spec.env.MISE_OFFLINE).toBe('1')
      return spec.args[0] === 'bin-paths'
        ? { code: 0, stdout: activeList, stderr: '', timedOut: false }
        : { code: 0, stdout: 'false\n', stderr: '', timedOut: false }
    })
    const env = { HOME: home, PATH: `${shimsDir}:${binDir}` }
    expect(
      await Promise.all(
        ['codex', 'agy', 'claude', 'grok'].map((c) =>
          isActiveVersionManagerShimCandidate(path.join(shimsDir, c), { env, cwd: home, runner })
        )
      )
    ).toEqual([true, true, false, false])
    expect(runner).toHaveBeenCalledTimes(2)
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'claude'), {
        env,
        cwd: home,
        runner
      })
    ).toBe(false)
    expect(runner).toHaveBeenCalledTimes(2)
    activeList = 'codex\nagy\nclaude\n'
    clearVersionManagerShimCache()
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'claude'), {
        env,
        cwd: home,
        runner
      })
    ).toBe(true)
    expect(runner).toHaveBeenCalledTimes(4)

    const spyRunner = vi.fn<ShimProbeRunner>()
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'grok'), {
        env: { ...env, MISE_SHIMS_FALLBACK_TO_INSTALLED: 'true' },
        cwd: home,
        runner: spyRunner
      })
    ).toBe(true)
    expect(spyRunner).not.toHaveBeenCalled()

    clearVersionManagerShimCache()
    const olderRunner: ShimProbeRunner = async (spec) =>
      spec.args[0] === 'settings'
        ? {
            code: 1,
            stdout: '',
            stderr: 'unknown setting: shims.fallback_to_installed',
            timedOut: false
          }
        : spec.args.includes('--bin-names')
          ? { code: 2, stdout: '', stderr: "unexpected argument '--bin-names'", timedOut: false }
          : { code: 0, stdout: `${activeDir}\n`, stderr: '', timedOut: false }
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'codex'), {
        env,
        cwd: home,
        runner: olderRunner
      })
    ).toBe(true)
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'grok'), {
        env,
        cwd: home,
        runner: olderRunner
      })
    ).toBe(false)
  })

  it('handles asdf, volta, nodenv, pyenv, proto and fails open on timeout', async () => {
    const home = await makeTempDir()
    const binDir = path.join(home, 'bin')
    for (const mgr of ['asdf', 'volta', 'nodenv', 'pyenv', 'proto']) {
      await writeExec(path.join(binDir, mgr))
    }
    const asdfShim = path.join(home, '.asdf', 'shims', 'claude')
    const voltaBin = path.join(home, '.volta', 'bin', 'volta-shim')
    const voltaClaude = path.join(home, '.volta', 'bin', 'claude')
    const nodenvShim = path.join(home, '.nodenv', 'shims', 'codex')
    const pyenvShim = path.join(home, '.pyenv', 'shims', 'aider')
    const protoOk = path.join(home, '.proto', 'shims', 'claude')
    const protoAmb = path.join(home, '.proto', 'shims', 'other')
    await writeExec(asdfShim, '#!/bin/sh\nexec asdf exec "claude" "$@"\n')
    await writeExec(voltaBin)
    await symlink(voltaBin, voltaClaude)
    await writeExec(nodenvShim, '#!/bin/sh\nexec nodenv exec "codex" "$@"\n')
    await writeExec(pyenvShim, '#!/bin/sh\nexec pyenv exec "aider" "$@"\n')
    await writeExec(protoOk, '#!/bin/sh\nexec proto run claude-cli -- "$@"\n')
    await writeExec(protoAmb, '#!/bin/sh\nexec something-else\n')
    const env = { HOME: home, PATH: binDir }
    const runner: ShimProbeRunner = async (spec) => {
      const m = path.basename(spec.program)
      if (m === 'asdf') {
        return {
          code: 126,
          stdout: '',
          stderr: 'No version is set for command claude',
          timedOut: false
        }
      }
      if (m === 'volta') {
        return {
          code: 1,
          stdout: '',
          stderr: 'Could not locate executable "claude"',
          timedOut: false
        }
      }
      if (m === 'nodenv') {
        return { code: 0, stdout: '/usr/local/bin/codex\n', stderr: '', timedOut: false }
      }
      if (m === 'pyenv') {
        return { code: 127, stdout: '', stderr: 'pyenv: aider: command not found', timedOut: false }
      }
      return { code: 1, stdout: '', stderr: 'Tool claude-cli is not installed', timedOut: false }
    }
    expect(await isActiveVersionManagerShimCandidate(asdfShim, { env, cwd: home, runner })).toBe(
      false
    )
    expect(await isActiveVersionManagerShimCandidate(voltaClaude, { env, cwd: home, runner })).toBe(
      false
    )
    expect(await isActiveVersionManagerShimCandidate(nodenvShim, { env, cwd: home, runner })).toBe(
      true
    )
    expect(await isActiveVersionManagerShimCandidate(pyenvShim, { env, cwd: home, runner })).toBe(
      false
    )
    expect(await isActiveVersionManagerShimCandidate(protoOk, { env, cwd: home, runner })).toBe(
      false
    )
    expect(await isActiveVersionManagerShimCandidate(protoAmb, { env, cwd: home, runner })).toBe(
      true
    )
    clearVersionManagerShimCache()
    expect(
      await isActiveVersionManagerShimCandidate(asdfShim, {
        env,
        cwd: home,
        runner: async () => ({ code: null, stdout: '', stderr: '', timedOut: true })
      })
    ).toBe(true)
  })

  it('bounds concurrency to 4, detaches cancelled readers, supports Win/WSL, PATH order and refusal', async () => {
    const home = await makeTempDir()
    const binDir = path.join(home, 'bin')
    await writeExec(path.join(binDir, 'asdf'))
    const shims = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const p = path.join(home, '.asdf', 'shims', `tool${i}`)
        await writeExec(p, `#!/bin/sh\nexec asdf exec "tool${i}" "$@"\n`)
        return p
      })
    )
    const env = { HOME: home, PATH: binDir }
    let inFlight = 0
    let maxInFlight = 0
    const runner: ShimProbeRunner = async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      await new Promise((r) => setTimeout(r, 20))
      inFlight -= 1
      return { code: 126, stdout: '', stderr: 'No version is set', timedOut: false }
    }
    expect(
      (
        await Promise.all(
          shims.map((p) => isActiveVersionManagerShimCandidate(p, { env, cwd: home, runner }))
        )
      ).every((v) => !v)
    ).toBe(true)
    expect(maxInFlight).toBeLessThanOrEqual(4)

    clearVersionManagerShimCache()
    const ac = new AbortController()
    const cancelled = isActiveVersionManagerShimCandidate(shims[0], {
      env,
      cwd: home,
      runner,
      signal: ac.signal
    })
    const live = isActiveVersionManagerShimCandidate(shims[0], { env, cwd: home, runner })
    ac.abort(new Error('cancelled'))
    await expect(cancelled).rejects.toThrow('cancelled')
    expect(await live).toBe(false)

    expect(
      hasVersionManagerShimDirectory(['C:\\Users\\Dev\\AppData\\Local\\mise\\SHIMS'], {
        platform: 'win32',
        env: { USERPROFILE: 'C:\\Users\\Dev', LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local' }
      })
    ).toBe(true)
    const guestRunner: ShimProbeRunner = async (s) =>
      s.args[0] === 'bin-paths'
        ? { code: 0, stdout: 'codex\n', stderr: '', timedOut: false }
        : { code: 0, stdout: 'false\n', stderr: '', timedOut: false }
    const guestOpts = {
      platform: 'linux' as const,
      env: { HOME: '/home/wsl', PATH: '/home/wsl/.local/share/mise/shims:/usr/bin' },
      homePath: '/home/wsl',
      cwd: '/home/wsl',
      hostKey: 'wsl:Ubuntu',
      skipLocalFsInspection: true,
      runner: guestRunner
    }
    expect(
      await isActiveVersionManagerShimCandidate(
        '/home/wsl/.local/share/mise/shims/claude',
        guestOpts
      )
    ).toBe(false)
    expect(
      await isActiveVersionManagerShimCandidate(
        '/home/wsl/.local/share/mise/shims/codex',
        guestOpts
      )
    ).toBe(true)

    const miseDir = path.join(home, '.local', 'share', 'mise', 'shims')
    const realDir = path.join(home, 'real-bin')
    await writeExec(path.join(miseDir, 'claude'), '#!/bin/sh\n# mise\n')
    await writeExec(path.join(realDir, 'claude'))
    const hits = new Map<string, { dirIndex: number; candidate: string }>()
    await findCommandsOnLocalPath(['claude'], {
      env: { HOME: home, PATH: `${miseDir}:${realDir}` },
      onCandidateHit: (dirIndex, cmd, candidate) => {
        const prev = hits.get(cmd)
        if (!prev || dirIndex < prev.dirIndex) {
          hits.set(cmd, { dirIndex, candidate })
        }
      }
    })
    expect(hits.get('claude')?.candidate).toBe(path.join(miseDir, 'claude'))

    const miseBin = path.join(realDir, 'mise')
    await writeExec(miseBin)
    const inactiveShim = path.join(miseDir, 'grok')
    await symlink(miseBin, inactiveShim)
    await expect(
      resolveAgainAfterRefreshOnMissingProgram(
        async () => ({
          command: inactiveShim,
          configuredProgram: 'grok',
          env: { HOME: home, PATH: `${miseDir}:${realDir}` }
        }),
        undefined,
        { env: (r) => r.env, cwd: () => home, agent: 'grok' }
      )
    ).rejects.toThrow(/not a runnable program/)
  })
})
