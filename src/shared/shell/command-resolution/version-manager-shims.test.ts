import { execFile } from 'node:child_process'
import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearVersionManagerShimCache,
  collectRunnableNamesInDirs,
  DEFINITIVE_INACTIVE_RE,
  hasVersionManagerShimDirectory,
  isActiveVersionManagerShimCandidate,
  NO_SHIM_AUTO_INSTALL_ENV,
  readEnvValue,
  resolveActiveAgentCommandCandidate,
  type ShimProbeRunner
} from './version-manager-shims'
import { buildPosixCommandPathLookupScript } from './posix-command-path-lookup'
import { findCommandsOnLocalPath } from '../../../main/ipc/command-path/command-path-resolver'
import { detectAgentCommandsOnHost } from '../../../main/preflight/agent-command-detection'
import { detectWslCommandsOnPath } from '../../../main/ipc/preflight/preflight-wsl-agent-detection'
import { runWslProcess } from '../../../main/wsl/execution/wsl-runner'

const execFileAsync = promisify(execFile)

vi.mock('../../../main/wsl/execution/wsl-runner', () => ({ runWslProcess: vi.fn() }))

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
  vi.clearAllMocks()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('version-manager-shim parsing', () => {
  it('reads Windows PATH spellings, asdf inactive diagnostics, and unreadable manager dirs', async () => {
    // Windows quoted PATH entries and lowercase `path` env keys.
    expect(
      hasVersionManagerShimDirectory(['"C:\\Users\\Dev\\AppData\\Local\\mise\\SHIMS"'], {
        platform: 'win32',
        env: { USERPROFILE: 'C:\\Users\\Dev', LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local' }
      })
    ).toBe(true)
    expect(readEnvValue({ path: 'C:\\Windows' }, 'PATH', true)).toBe('C:\\Windows')

    for (const said of ['No version is set for command claude', 'no versions set for claude']) {
      expect(DEFINITIVE_INACTIVE_RE.asdf.test(said)).toBe(true)
    }
    expect(DEFINITIVE_INACTIVE_RE.asdf.test('No claude executable found for nodejs 22')).toBe(true)
    // An unreadable bin dir is indeterminate, never proof that a shim is inactive.
    const missing = path.join(await makeTempDir(), 'missing')
    expect(await collectRunnableNamesInDirs([missing], process.platform, {})).toBeNull()
  })
})

// POSIX fixtures: Windows resolves managers as .exe/.cmd, so these cases run on macOS/Linux only.
describe.skipIf(process.platform === 'win32')('version-manager-shims', () => {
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

  it('batches mise shims, caches warm/passive hits, invalidates on clear, and handles fallback/older mise', async () => {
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
    // Warm cache + passive useCachedOnly reuse verdict with zero new spawns.
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'claude'), {
        env,
        cwd: home,
        runner,
        useCachedOnly: true
      })
    ).toBe(false)
    expect(runner).toHaveBeenCalledTimes(2)
    // A Refresh elsewhere expires the cache but passive reads keep the last verdict without spawning.
    clearVersionManagerShimCache()
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'claude'), {
        env,
        cwd: home,
        runner,
        useCachedOnly: true
      })
    ).toBe(false)
    expect(runner).toHaveBeenCalledTimes(2)
    // Explicit Refresh clears cache and re-probes immediately.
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
    // Passive cache miss after clear does not spawn.
    clearVersionManagerShimCache()
    expect(
      await isActiveVersionManagerShimCandidate(path.join(shimsDir, 'grok'), {
        env,
        cwd: home,
        runner,
        useCachedOnly: true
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

  it('bounds concurrency to 4, detaches cancelled readers, handles Win quoted PATH and PATH order', async () => {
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
    let completed = 0
    const pending: PromiseWithResolvers<void>[] = []
    const runner: ShimProbeRunner = async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      const gate = Promise.withResolvers<void>()
      pending.push(gate)
      await gate.promise
      inFlight -= 1
      completed += 1
      return { code: 126, stdout: '', stderr: 'No version is set', timedOut: false }
    }
    const batchPromise = Promise.all(
      shims.map((p) => isActiveVersionManagerShimCandidate(p, { env, cwd: home, runner }))
    )
    await vi.waitFor(() => expect(pending.length).toBe(4))
    expect(maxInFlight).toBe(4)
    await vi.waitFor(() => {
      while (pending.length > 0) {
        pending.shift()!.resolve()
      }
      expect(completed).toBe(shims.length)
      expect(inFlight).toBe(0)
    })
    expect((await batchPromise).every((v) => !v)).toBe(true)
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
    await vi.waitFor(() => expect(pending.length).toBe(1))
    ac.abort(new Error('cancelled'))
    await expect(cancelled).rejects.toThrow('cancelled')
    pending.shift()!.resolve()
    expect(await live).toBe(false)

    // Collects all PATH directory hits so an inactive shim at dirIndex 0 does not hide a later real binary.
    const miseDir = path.join(home, '.local', 'share', 'mise', 'shims')
    const realDir = path.join(home, 'real-bin')
    await writeExec(path.join(miseDir, 'claude'), '#!/bin/sh\n# mise\n')
    await writeExec(path.join(realDir, 'claude'))
    const hits: { dirIndex: number; candidate: string }[] = []
    await findCommandsOnLocalPath(['claude'], {
      env: { HOME: home, PATH: `${miseDir}:${realDir}` },
      onCandidateHit: (dirIndex, _cmd, candidate) => hits.push({ dirIndex, candidate })
    })
    expect(hits).toEqual([
      { dirIndex: 0, candidate: path.join(miseDir, 'claude') },
      { dirIndex: 1, candidate: path.join(realDir, 'claude') }
    ])
  })

  it.skipIf(process.platform === 'win32')(
    'falls through past an inactive shim to a real binary later on PATH, in install dirs, or in WSL',
    async () => {
      const home = await makeTempDir()
      const binDir = path.join(home, 'bin')
      const miseDir = path.join(home, '.local', 'share', 'mise', 'shims')
      const localBin = path.join(home, '.local', 'bin')
      const fakeMise = path.join(binDir, 'mise')
      const claudeShim = path.join(miseDir, 'claude')
      const codexShim = path.join(miseDir, 'codex')
      const grokShim = path.join(miseDir, 'grok')
      const realClaude = path.join(localBin, 'claude')
      await writeExec(
        fakeMise,
        '#!/bin/sh\nif [ "$1" = "settings" ]; then echo false; exit 0; fi\nif [ "$1" = "bin-paths" ]; then echo codex; exit 0; fi\nexit 1\n'
      )
      await mkdir(miseDir, { recursive: true })
      await symlink(fakeMise, claudeShim)
      await symlink(fakeMise, codexShim)
      await symlink(fakeMise, grokShim)
      await writeExec(realClaude)

      const envWithBoth = { HOME: home, PATH: `${miseDir}:${binDir}:${localBin}` }
      expect(
        await resolveActiveAgentCommandCandidate(claudeShim, { env: envWithBoth, cwd: home })
      ).toBe(realClaude)
      expect(
        await resolveActiveAgentCommandCandidate(codexShim, { env: envWithBoth, cwd: home })
      ).toBe(codexShim)
      expect(
        await resolveActiveAgentCommandCandidate(grokShim, { env: envWithBoth, cwd: home })
      ).toBeNull()
      expect(
        await resolveActiveAgentCommandCandidate(claudeShim, {
          env: envWithBoth,
          cwd: home,
          allowFallbackSearch: false
        })
      ).toBeNull()
      // A relative PATH entry after the shim resolves against the launch cwd.
      const relClaude = path.join(home, 'rel-bin', 'claude')
      await writeExec(relClaude)
      expect(
        await resolveActiveAgentCommandCandidate(claudeShim, {
          env: { HOME: home, PATH: `${miseDir}:${binDir}:rel-bin` },
          cwd: home
        })
      ).toBe(relClaude)

      const prevPath = process.env.PATH
      const prevHome = process.env.HOME
      try {
        process.env.HOME = home
        process.env.PATH = `${miseDir}:${binDir}:${localBin}`
        const onPath = await detectAgentCommandsOnHost(['claude', 'codex', 'grok'], { cwd: home })
        expect([...onPath].sort()).toEqual(['claude', 'codex'])
        // An explicit path to an inactive shim is refused, never swapped for a later binary.
        expect([...(await detectAgentCommandsOnHost([claudeShim], { cwd: home }))]).toEqual([])

        // Also falls through to install dirs (~/.local/bin) when PATH only has the inactive shim.
        process.env.PATH = `${miseDir}:${binDir}`
        const viaInstallDir = await detectAgentCommandsOnHost(['claude', 'codex', 'grok'], {
          cwd: home
        })
        expect([...viaInstallDir].sort()).toEqual(['claude', 'codex'])
      } finally {
        if (prevPath === undefined) {
          delete process.env.PATH
        } else {
          process.env.PATH = prevPath
        }
        if (prevHome === undefined) {
          delete process.env.HOME
        } else {
          process.env.HOME = prevHome
        }
      }

      // POSIX collectAll lookup returns both earlier shim and later real binary.
      const lookup = [
        buildPosixCommandPathLookupScript(
          { kind: 'literal', value: 'claude' },
          { collectAll: true }
        ),
        'printf "%s\\n" "$resolved"'
      ].join('\n')
      const { stdout } = await execFileAsync('/bin/sh', ['-c', lookup], {
        encoding: 'utf8',
        env: { PATH: `${miseDir}:${localBin}` }
      })
      expect(stdout.trim().split('\n')).toEqual([claudeShim, realClaude])

      // WSL detection accepts claude when a real guest binary follows an inactive mise shim,
      // and does not poison the shim cache for a sibling manager (asdf) when another command has a real binary.
      const mockRunWsl = vi.mocked(runWslProcess)
      mockRunWsl.mockReset()
      mockRunWsl
        .mockResolvedValueOnce({
          code: 0,
          timedOut: false,
          environmentResolved: true,
          stderr: '',
          stdout: [
            '__ORCA_AGENT_ENV__HOME=/home/wsl',
            '__ORCA_AGENT_ENV__PATH=/home/wsl/.local/share/mise/shims:/home/wsl/.asdf/shims:/home/wsl/.local/bin',
            '__ORCA_AGENT_PATH__claude\t/home/wsl/.local/share/mise/shims/claude',
            '__ORCA_AGENT_PATH__claude\t/home/wsl/.local/bin/claude',
            '__ORCA_AGENT_PATH__grok\t/home/wsl/.asdf/shims/grok'
          ].join('\n')
        })
        .mockResolvedValueOnce({
          code: 0,
          timedOut: false,
          environmentResolved: true,
          stderr: '',
          stdout: ['__ORCA_SHIM_RES__0\t126\tNo version is set for command grok'].join('\n')
        })
      const wslFound = await detectWslCommandsOnPath({ distro: 'Ubuntu' }, ['claude', 'grok'])
      expect([...wslFound]).toEqual(['claude'])
      // Second call must still reject mise-only grok (mise cache must not be poisoned by claude's unqueried shim).
      mockRunWsl
        .mockResolvedValueOnce({
          code: 0,
          timedOut: false,
          environmentResolved: true,
          stderr: '',
          stdout: [
            '__ORCA_AGENT_ENV__HOME=/home/wsl',
            '__ORCA_AGENT_ENV__PATH=/home/wsl/.local/share/mise/shims:/home/wsl/.asdf/shims:/home/wsl/.local/bin',
            '__ORCA_AGENT_PATH__kimi\t/home/wsl/.local/share/mise/shims/kimi'
          ].join('\n')
        })
        .mockResolvedValueOnce({
          code: 0,
          timedOut: false,
          environmentResolved: true,
          stderr: '',
          stdout: ['__ORCA_SHIM_RES__0\t0\tcodex', '__ORCA_SHIM_RES__1\t0\tfalse'].join('\n')
        })
      const wslFound2 = await detectWslCommandsOnPath({ distro: 'Ubuntu' }, ['kimi'])
      expect([...wslFound2]).toEqual([])
    }
  )

  it('batches WSL shim queries into 1 follow-up call and fails open when manager is missing', async () => {
    const mockRunWsl = vi.mocked(runWslProcess)
    mockRunWsl
      .mockResolvedValueOnce({
        code: 0,
        timedOut: false,
        environmentResolved: true,
        stderr: '',
        stdout: [
          '__ORCA_AGENT_ENV__HOME=/home/wsl',
          '__ORCA_AGENT_ENV__PATH=/home/wsl/.local/share/mise/shims:/home/wsl/.asdf/shims:/usr/bin',
          '__ORCA_AGENT_PATH__codex\t/home/wsl/.local/share/mise/shims/codex',
          '__ORCA_AGENT_PATH__claude\t/home/wsl/.local/share/mise/shims/claude',
          '__ORCA_AGENT_PATH__aider\t/home/wsl/.asdf/shims/aider'
        ].join('\n')
      })
      .mockResolvedValueOnce({
        code: 0,
        timedOut: false,
        environmentResolved: true,
        stderr: '',
        stdout: [
          '__ORCA_SHIM_RES__0\t0\tcodex',
          '__ORCA_SHIM_RES__1\t0\tfalse',
          '__ORCA_SHIM_RES__2\t127\t__ORCA_MGR_MISSING__'
        ].join('\n')
      })
    const found = await detectWslCommandsOnPath({ distro: 'Ubuntu' }, ['codex', 'claude', 'aider'])
    expect(mockRunWsl).toHaveBeenCalledTimes(2)
    // codex active in mise, claude inactive in mise, aider fails open when asdf binary is missing.
    expect([...found].sort()).toEqual(['aider', 'codex'])
  })

  it('answers every WSL shim from one slow batch without probe slots timing out', async () => {
    vi.useFakeTimers()
    try {
      const names = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']
      const mockRunWsl = vi.mocked(runWslProcess)
      mockRunWsl.mockReset()
      mockRunWsl
        .mockResolvedValueOnce({
          code: 0,
          timedOut: false,
          environmentResolved: true,
          stderr: '',
          stdout: [
            '__ORCA_AGENT_ENV__HOME=/home/wsl',
            '__ORCA_AGENT_ENV__PATH=/home/wsl/.asdf/shims:/usr/bin',
            ...names.map((n) => `__ORCA_AGENT_PATH__${n}\t/home/wsl/.asdf/shims/${n}`)
          ].join('\n')
        })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) =>
              setTimeout(
                () =>
                  resolve({
                    code: 0,
                    timedOut: false,
                    environmentResolved: true,
                    stderr: '',
                    stdout: names
                      .map((_, i) => `__ORCA_SHIM_RES__${i}\t126\tNo version is set`)
                      .join('\n')
                  }),
                3_000
              )
            )
        )
      const found = detectWslCommandsOnPath({ distro: 'Ubuntu' }, names)
      await vi.advanceTimersByTimeAsync(3_100)
      expect([...(await found)]).toEqual([])
      expect(mockRunWsl).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
