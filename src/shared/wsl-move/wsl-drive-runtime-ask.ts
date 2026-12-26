// Once-only ask for Windows-drive projects running in WSL (bridge going away); reads saved state only, never wsl.exe.
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { resolveProjectExecutionRuntime } from '../execution-host/project-execution-runtime'
import {
  normalizeGlobalWindowsRuntimeDefault,
  normalizeProjectRuntimePreference,
  type GlobalWindowsRuntimeDefault
} from '../execution-host/project-runtime-preference'
import { parseWslUncPath } from '../file-access/wsl-paths'
import type { Project } from '../project/project-types'
import type { Repo } from '../repository/repo-types'

/** "Not now" holds every one of these asks back this long. */
export const WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000

/** One snooze for all the asks, so a "Not now" never just reveals the next card. */
export type WslDriveRuntimeAskState = {
  notNowUntil?: number
  /** Set when the global switch held an 'auto' account target in WSL, so only we release it. */
  accountHold?: { distro: string; previousWslDistro: string | null }
  /** Projects whose own card was answered (Not now, Clone), so they no longer hold the global ask back. */
  answeredProjectIds?: string[]
  /** "Don't ask again" on the global default card; never lapses, unlike `notNowUntil`. */
  globalDefaultDeclined?: boolean
}

export type WslDriveRuntimeAskSetting = {
  /** "Not now" on the ask to move WSL-runtime Windows-drive projects to Windows. */
  wslDriveRuntimeAsk?: WslDriveRuntimeAskState
}

export type WslDriveRuntimeAskSettings = WslDriveRuntimeAskSetting & {
  localWindowsRuntimeDefault?: GlobalWindowsRuntimeDefault
}

export type WslDriveRuntimeAskProject = {
  projectId: string
  displayName: string
  /** Null when the WSL runtime names no distro (a global default left without one). */
  distro: string | null
  /** The first Windows-drive repo's remote, for "Clone into <distro>". */
  cloneUrl: string | null
  /** A folder lives in WSL too, which the Windows runtime would break: only Clone is offered. */
  hasWslFolder: boolean
  /** Another distro one of its workspaces runs in, by its `\\wsl.localhost` path; null when none. */
  otherDistro: string | null
}

export type AskProject = Pick<
  Project,
  'id' | 'displayName' | 'sourceRepoIds' | 'localWindowsRuntimePreference'
>
export type AskRepo = Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'> &
  Partial<Pick<Repo, 'gitRemoteIdentity'>>

/** Drive letter -> the share main last learned it maps to, without reading it; missing = unknown. */
export type DriveShares = Readonly<Record<string, string | null>>

const DRIVE_PATH = /^([A-Za-z]):[\\/]/

/** A local drive (not one mapped to a `\\wsl.localhost` or `\\wsl$` share), known without a read. */
export function isKnownWindowsDrivePath(path: string, shares: DriveShares): boolean {
  const letter = DRIVE_PATH.exec(path)?.[1]?.toUpperCase()
  if (!letter) {
    return false
  }
  if (letter === 'C') {
    return true
  }
  // Unknown letters wait: reading a drive mapped to a distro share would boot that distro.
  const share = shares[letter]
  return share !== undefined && (share === null || parseWslUncPath(share) === null)
}

/** A `\\wsl.localhost`/`\\wsl$` folder, or one on a drive last known mapped to such a share. */
function isWslFolderPath(path: string, shares: DriveShares): boolean {
  if (parseWslUncPath(path)) {
    return true
  }
  const letter = DRIVE_PATH.exec(path)?.[1]?.toUpperCase()
  const share = letter ? shares[letter] : undefined
  return typeof share === 'string' && parseWslUncPath(share) !== null
}

/** True while a "Not now" holds; a lapse further away than the snooze means the clock went back. */
export function wslDriveRuntimeAskSnoozed(
  settings: WslDriveRuntimeAskSettings | null | undefined,
  now: number
): boolean {
  const until = settings?.wslDriveRuntimeAsk?.notNowUntil
  return typeof until === 'number' && now < until && until - now <= WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS
}

/** The WSL distro the project runs in (null: none named), or undefined when it isn't WSL. */
export function wslDistroOf(
  project: AskProject,
  globalDefault: GlobalWindowsRuntimeDefault | undefined
): string | null | undefined {
  // No WSL facts are passed in, so a missing distro can't make this read as Windows.
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: project.id,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: globalDefault
  })
  if (resolution.status === 'repair-required') {
    return resolution.repair.preferredRuntime.distro
  }
  return resolution.runtime.kind === 'wsl' ? resolution.runtime.distro : undefined
}

/**
 * Orca's Git already runs on Windows, terminals kept in WSL by choice (converted from a UNC
 * drive path, or Use Git for Windows): the card would only offer to move it again.
 */
function runsWindowsGit(project: AskProject): boolean {
  // Normalized, as the runtime reads it: a malformed WSL pin runs Git in WSL after all.
  const preference = normalizeProjectRuntimePreference(project.localWindowsRuntimePreference)
  return preference.kind === 'wsl' && preference.git === 'windows-host'
}

/** Projects to ask about: every folder on a local Windows drive, runtime WSL, no "Not now" holding. */
export function wslDriveRuntimeAskProjects(input: {
  isWindows: boolean
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  driveShares: DriveShares
  settings: WslDriveRuntimeAskSettings | null | undefined
  now: number
  worktreePathsByRepo?: Readonly<Record<string, readonly string[]>>
}): WslDriveRuntimeAskProject[] {
  if (!input.isWindows || !input.settings || wslDriveRuntimeAskSnoozed(input.settings, input.now)) {
    return []
  }
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  const asks: WslDriveRuntimeAskProject[] = []
  for (const project of input.projects) {
    // Other hosts' repos don't follow this computer's runtime, so only local ones count.
    const local = project.sourceRepoIds
      .map((id) => reposById.get(id))
      .filter(
        (repo): repo is AskRepo =>
          repo !== undefined && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )
    const onDrive = local.filter((repo) => isKnownWindowsDrivePath(repo.path, input.driveShares))
    const inWsl = local.filter((repo) => isWslFolderPath(repo.path, input.driveShares))
    // A local folder of unknown kind waits until its drive is known.
    if (onDrive.length === 0 || onDrive.length + inWsl.length !== local.length) {
      continue
    }
    const distro = wslDistroOf(project, input.settings.localWindowsRuntimeDefault)
    if (distro !== undefined && !runsWindowsGit(project)) {
      const remote = onDrive.find((repo) => repo.gitRemoteIdentity?.remoteUrl)?.gitRemoteIdentity
      asks.push({
        projectId: project.id,
        displayName: project.displayName,
        distro,
        cloneUrl: remote?.remoteUrl ?? null,
        hasWslFolder: inWsl.length > 0,
        otherDistro: otherInferredDistro(local, input.worktreePathsByRepo ?? {}, distro)
      })
    }
  }
  // An answered card (Not now, Clone) never shadows one not yet asked; stable, so each group keeps its order.
  const answered = new Set(input.settings.wslDriveRuntimeAsk?.answeredProjectIds ?? [])
  return [
    ...asks.filter((ask) => !answered.has(ask.projectId)),
    ...asks.filter((ask) => answered.has(ask.projectId))
  ]
}

function otherInferredDistro(
  repos: readonly AskRepo[],
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>,
  distro: string | null
): string | null {
  for (const repo of repos) {
    for (const path of [repo.path, ...(worktreePathsByRepo[repo.id] ?? [])]) {
      const inferred = parseWslUncPath(path)?.distro
      if (inferred && inferred.toLowerCase() !== distro?.toLowerCase()) {
        return inferred
      }
    }
  }
  return null
}

/** Non-C: letters worth classifying: only local repos of projects that run in WSL, and none while "Not now" holds. */
export function wslDriveRuntimeAskDriveLetters(input: {
  isWindows: boolean
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  settings: WslDriveRuntimeAskSettings | null | undefined
  now: number
}): string[] {
  if (!input.isWindows || !input.settings || wslDriveRuntimeAskSnoozed(input.settings, input.now)) {
    return []
  }
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  const letters = new Set<string>()
  for (const project of input.projects) {
    if (
      wslDistroOf(project, input.settings.localWindowsRuntimeDefault) === undefined ||
      runsWindowsGit(project)
    ) {
      continue
    }
    for (const id of project.sourceRepoIds) {
      const repo = reposById.get(id)
      const letter = repo ? DRIVE_PATH.exec(repo.path)?.[1]?.toUpperCase() : undefined
      if (
        repo &&
        letter &&
        letter !== 'C' &&
        getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      ) {
        letters.add(letter)
      }
    }
  }
  return [...letters].sort()
}

/** Conflicts that still hold the global ask back: only ones with a card of their own, not yet answered. */
export function blockingGlobalConflicts(
  conflicts: readonly string[],
  askable: readonly WslDriveRuntimeAskProject[],
  settings: WslDriveRuntimeAskSettings | null | undefined
): string[] {
  const answered = settings?.wslDriveRuntimeAsk?.answeredProjectIds ?? []
  return conflicts.filter(
    (id) => !answered.includes(id) && askable.some((ask) => ask.projectId === id)
  )
}

/** Records an answer to a project's card, dropping answers for projects since removed; the rest is kept. */
export function markWslDriveRuntimeAskAnswered(
  state: WslDriveRuntimeAskState | undefined,
  projectId: string,
  liveProjectIds: readonly string[]
): WslDriveRuntimeAskState {
  const kept = (state?.answeredProjectIds ?? []).filter(
    (id) => id !== projectId && liveProjectIds.includes(id)
  )
  return { ...state, answeredProjectIds: [...kept, projectId] }
}

/** Whether to ask about a WSL global default: only once a Windows-drive project runs in WSL, so a WSL-only setup is never asked. */
export function wslDriveRuntimeAsksGlobalDefault(input: {
  isWindows: boolean
  settings: WslDriveRuntimeAskSettings | null | undefined
  now: number
  /** From wslDriveRuntimeAskProjects: local Windows-drive projects that run in WSL. */
  askable: readonly WslDriveRuntimeAskProject[]
}): boolean {
  if (
    !input.isWindows ||
    !input.settings ||
    input.askable.length === 0 ||
    input.settings.wslDriveRuntimeAsk?.globalDefaultDeclined === true ||
    wslDriveRuntimeAskSnoozed(input.settings, input.now)
  ) {
    return false
  }
  const normalized = normalizeGlobalWindowsRuntimeDefault(input.settings.localWindowsRuntimeDefault)
  return normalized.kind === 'wsl' && normalized.distro !== null
}

/** "Don't ask again" on the global card: kept for good; project cards still ask on their own schedule. */
export function declineWslDriveRuntimeGlobalAsk(
  state: WslDriveRuntimeAskState | undefined
): WslDriveRuntimeAskState {
  return { ...state, globalDefaultDeclined: true }
}

/** "Not now": the only write is the snooze itself. */
export function snoozeWslDriveRuntimeAsk(
  state: WslDriveRuntimeAskState | undefined,
  now: number
): WslDriveRuntimeAskState {
  return { ...state, notNowUntil: now + WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS }
}
