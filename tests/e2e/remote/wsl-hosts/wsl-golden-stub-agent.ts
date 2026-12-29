import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import type { Page } from '@stablyai/playwright-test'
import {
  filterUserWslDistros,
  parseWslDistros
} from '../../../../src/main/wsl/discovery/wsl-distro-list-output'
import { buildWslExecArgs } from '../../../../src/shared/shell/wsl/wsl-login-shell-command'

/** A WSL-only path makes the stub marker proof that the pane ran in the distro. */
const WSL_STUB_PATH = '/usr/local/bin/golden-stub-agent'
const WSL_STUB_AGENT_LINK = '/usr/local/bin/codex'
const WSL_STUB_BACKUP_PATH = '/usr/local/bin/golden-stub-agent.orca-e2e-backup'
/** mkdir is atomic in the distro, so the lock dir serializes overlapping invocations. */
const WSL_STUB_LOCK_PATH = '/usr/local/bin/golden-stub-agent.orca-e2e-lock'
const WSL_STUB_LINK_MARKER = `${WSL_STUB_LOCK_PATH}/created-codex-link`
const WSL_STUB_STAGED_MARKER = `${WSL_STUB_LOCK_PATH}/staged-stub`
const WSL_STUB_LOCK_STALE_MINUTES = 10
const WSL_STUB_LOCK_WAIT_SECONDS = 30

// Undoes a lock holder that died mid-run, so its leftovers cannot poison later invocations.
const RECLAIM_STALE_LOCK_SCRIPT =
  `if [ -e ${WSL_STUB_LINK_MARKER} ]; then rm -f ${WSL_STUB_AGENT_LINK}; fi; ` +
  `if [ -e ${WSL_STUB_STAGED_MARKER} ]; then rm -f ${WSL_STUB_PATH}; fi; ` +
  `if [ -e ${WSL_STUB_BACKUP_PATH} ] || [ -L ${WSL_STUB_BACKUP_PATH} ]; then ` +
  `mv ${WSL_STUB_BACKUP_PATH} ${WSL_STUB_PATH}; fi; ` +
  `rm -rf ${WSL_STUB_LOCK_PATH}`

const ACQUIRE_LOCK_SCRIPT =
  `mkdir -p /usr/local/bin || exit 1; i=0; ` +
  `while [ $i -lt ${WSL_STUB_LOCK_WAIT_SECONDS} ]; do ` +
  `if mkdir ${WSL_STUB_LOCK_PATH} 2>/dev/null; then printf acquired; exit 0; fi; ` +
  `if [ -n "$(find ${WSL_STUB_LOCK_PATH} -maxdepth 0 -mmin +${WSL_STUB_LOCK_STALE_MINUTES} ` +
  `2>/dev/null)" ]; then ${RECLAIM_STALE_LOCK_SCRIPT}; else sleep 1; fi; i=$((i+1)); ` +
  `done; printf timeout`

// Keep the cross-boundary script newline-free to avoid Windows argv-encoding surprises.
// Moving the entry avoids following and overwriting a pre-existing symlink.
const BACKUP_EXISTING_STUB_SCRIPT =
  `mkdir -p /usr/local/bin && ` +
  `if [ -e ${WSL_STUB_BACKUP_PATH} ] || [ -L ${WSL_STUB_BACKUP_PATH} ]; then exit 1; fi && ` +
  `if [ -e ${WSL_STUB_PATH} ] || [ -L ${WSL_STUB_PATH} ]; then ` +
  `mv ${WSL_STUB_PATH} ${WSL_STUB_BACKUP_PATH} && ` +
  `printf backed-up; else printf none; fi`

// The marker is written first so stale-lock recovery only removes a stub this helper wrote.
const STAGE_SCRIPT =
  `mkdir -p /usr/local/bin && : > ${WSL_STUB_STAGED_MARKER} && ` +
  `printf '#!/bin/sh\\ncase " $* " in *" app-server "*) echo "error: unrecognized subcommand app-server" >&2; exit 2;; esac\\necho GOLDEN_STUB_AGENT_READY\\nexec sleep 3600\\n' > ${WSL_STUB_PATH} && ` +
  `chmod 0755 ${WSL_STUB_PATH}`

// The marker is written before the link so a crashed run over-reports rather than leaks a link.
const STAGE_CODEX_LINK_IF_MISSING_SCRIPT =
  `if [ -e ${WSL_STUB_AGENT_LINK} ] || [ -L ${WSL_STUB_AGENT_LINK} ]; then ` +
  `printf existing; else : > ${WSL_STUB_LINK_MARKER} && ` +
  `ln -s ${WSL_STUB_PATH} ${WSL_STUB_AGENT_LINK} && printf created; fi`

// `;` between steps so the lock is released even when a restore step fails.
function buildRestoreScript(stage: WslGoldenStubAgentStage): string {
  const steps: string[] = []
  if (stage.ownsStubPath) {
    const removed = stage.createdCodexLink
      ? `${WSL_STUB_AGENT_LINK} ${WSL_STUB_PATH}`
      : WSL_STUB_PATH
    steps.push(`rm -f ${removed}`)
    if (stage.backedUpStub) {
      steps.push(`mv ${WSL_STUB_BACKUP_PATH} ${WSL_STUB_PATH}`)
    }
  }
  if (stage.heldLock) {
    steps.push(`rm -rf ${WSL_STUB_LOCK_PATH}`)
  }
  return steps.join(' ; ')
}

const WSL_ANSWER_TIMEOUT_MS = 20_000

/** WSL is stuck or still held by an earlier run: a failure to report, not a host to skip. */
class WslStuckError extends Error {}

function describeWslDistros(): string {
  try {
    return execFileSync('wsl.exe', ['--list', '--verbose'], {
      encoding: 'utf8',
      env: { ...process.env, WSL_UTF8: '1' },
      stdio: 'pipe',
      timeout: 5_000,
      windowsHide: true
    })
  } catch (error) {
    return `wsl --list --verbose failed too: ${String(error)}`
  }
}

// --exec prevents wsl.exe from expanding shell variables in argv.
function runInWslAsRoot(distro: string, script: string, timeout = WSL_ANSWER_TIMEOUT_MS): string {
  try {
    return execFileSync(
      'wsl.exe',
      ['-u', 'root', ...buildWslExecArgs(distro, ['sh', '-c', script])],
      { encoding: 'utf8', stdio: 'pipe', timeout, windowsHide: true }
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ETIMEDOUT') {
      throw new WslStuckError(
        `WSL did not answer the test's own command in ${timeout / 1000} s.\n${describeWslDistros()}`
      )
    }
    throw error
  }
}

/** The distro Orca will list first, read without Orca; none on a computer without WSL. */
function readFirstWslDistro(): string | undefined {
  try {
    const list = execFileSync('wsl.exe', ['--list', '--quiet'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true
    })
    // UTF-16, unless WSL_UTF8 is set.
    const text = list.toString(list.includes(0) ? 'utf16le' : 'utf8')
    return filterUserWslDistros(parseWslDistros(text))[0]
  } catch {
    return undefined
  }
}

/** Starts the distro the test will use and keeps it up until the returned call. */
export async function keepFirstWslDistroRunning(): Promise<() => Promise<void>> {
  const distro = readFirstWslDistro()
  if (!distro) {
    return async () => {}
  }
  // Closing its input ends the guest process, so the distro may stop again.
  const guest = spawn(
    'wsl.exe',
    buildWslExecArgs(distro, ['sh', '-c', 'echo up; exec cat >/dev/null']),
    // Longer than the test may take, so a stuck wsl.exe ends too.
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 150_000 }
  )
  const ended = new Promise<void>((resolve) => {
    guest.once('error', () => resolve())
    guest.once('close', () => resolve())
  })
  guest.stdin.on('error', () => {})
  const isUp = await Promise.race([once(guest.stdout, 'data').then(() => true), ended])
  console.log(`[e2e] ${distro} ${isUp ? 'is up before the app' : 'did not start'}`)
  return async () => {
    guest.stdin.end()
    await ended
  }
}

export async function getFirstWslDistro(page: Page): Promise<string | null> {
  const [available, distros] = await page.evaluate(() =>
    Promise.all([
      window.api.runtime.call({ method: 'host.wsl.isAvailable' }),
      window.api.runtime.call({ method: 'host.wsl.listDistros' })
    ])
  )
  if (!available.ok || !distros.ok) {
    throw new Error('This computer did not say which WSL distros it has')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host.wsl.listDistros answers string[].
  return available.result === true ? ((distros.result as string[])[0] ?? null) : null
}

export type WslGoldenStubAgentStage = {
  createdCodexLink: boolean
  backedUpStub: boolean
  ownsStubPath: boolean
  heldLock: boolean
}

/** Returns null when the distro cannot stage the stub; throws when WSL is stuck. Holds a distro lock until cleanup. */
export function stageWslGoldenStubAgent(distro: string): WslGoldenStubAgentStage | null {
  const stage: WslGoldenStubAgentStage = {
    createdCodexLink: false,
    backedUpStub: false,
    ownsStubPath: false,
    heldLock: false
  }
  try {
    const lockTimeout = WSL_STUB_LOCK_WAIT_SECONDS * 1000 + WSL_ANSWER_TIMEOUT_MS
    const lock = runInWslAsRoot(distro, ACQUIRE_LOCK_SCRIPT, lockTimeout).trim()
    if (lock === 'timeout') {
      throw new WslStuckError(`An earlier run still holds ${WSL_STUB_LOCK_PATH} in ${distro}.`)
    }
    if (lock !== 'acquired') {
      return null
    }
    stage.heldLock = true
    stage.backedUpStub = runInWslAsRoot(distro, BACKUP_EXISTING_STUB_SCRIPT).trim() === 'backed-up'
    stage.ownsStubPath = true
    runInWslAsRoot(distro, STAGE_SCRIPT)
    stage.createdCodexLink =
      runInWslAsRoot(distro, STAGE_CODEX_LINK_IF_MISSING_SCRIPT).trim() === 'created'
    return stage
  } catch (error) {
    if (error instanceof WslStuckError) {
      // The stuck command may still finish, so its lock stays for stale-lock recovery to undo.
      throw error
    }
    removeWslGoldenStubAgent(distro, stage)
    return null
  }
}

export function removeWslGoldenStubAgent(distro: string, stage: WslGoldenStubAgentStage): void {
  const script = buildRestoreScript(stage)
  if (!script) {
    return
  }
  try {
    runInWslAsRoot(distro, script)
    stage.heldLock = false
    stage.ownsStubPath = false
  } catch (error) {
    // Best-effort cleanup; a leftover stub only affects this fixture's own name.
    console.warn(`[e2e] Could not remove the WSL stub agent: ${String(error)}`)
  }
}

/** Retargets project agent detection and terminal spawning to WSL. */
export async function useWslRuntimeForActiveProject(page: Page, distro: string): Promise<void> {
  await page.evaluate(async (wslDistro) => {
    const store = window.__store
    if (!store) {
      throw new Error('Orca store is unavailable')
    }
    const state = store.getState()
    const worktreeId = state.activeWorktreeId
    if (!worktreeId) {
      throw new Error('No active worktree')
    }
    const activeWorktree = Object.values(state.worktreesByRepo)
      .flat()
      .find((worktree) => worktree.id === worktreeId)
    const activeProject = state.projects.find((project) =>
      activeWorktree ? project.sourceRepoIds.includes(activeWorktree.repoId) : false
    )
    if (!activeProject) {
      throw new Error('No active project')
    }
    await state.updateProject(
      activeProject.id,
      {
        localWindowsRuntimePreference: { kind: 'wsl', distro: wslDistro }
      },
      'local'
    )
  }, distro)
}
