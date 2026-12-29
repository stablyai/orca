import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison,
  normalizeRuntimePathForLocalPlatform
} from '../file-access/cross-platform-path'
import {
  windowsDriveSeparatorKey,
  WORKTREE_ID_SEPARATOR
} from '../terminal/pty/lifecycle/pty-session-id-format'
import { parseWslUncPath, toWindowsWslUncPath } from '../file-access/wsl-paths'
import type { Repo } from '../repository/repo-types'
import { isFolderRepo } from '../repository/repo-kind'

export type ParsedWorktreeId = {
  repoId: string
  worktreePath: string
}

export const FOLDER_WORKSPACE_INSTANCE_SEPARATOR = '::workspace:'
const FOLDER_WORKSPACE_INSTANCE_SUFFIX = new RegExp(
  `${FOLDER_WORKSPACE_INSTANCE_SEPARATOR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[0-9a-f-]{36}$`
)

type MainWorktreeRepo = Pick<Repo, 'id' | 'path' | 'kind' | 'folderUpgradeGitRootPath'>
// Why: `kind` decides the spelling, so a narrowed `{ id, path }` must not compile as a Git repo.
type KeysOf<T, K extends PropertyKey> = [K] extends [keyof T] ? unknown : never

/** Full repoId::path (#16447); a Git checkout takes Git's listed spelling (`C:/…`, `\\wsl.localhost\…`), a folder project its saved one. */
export function getRepoMainWorktreeId<T extends MainWorktreeRepo>(
  repo: T & KeysOf<T, 'kind' | 'folderUpgradeGitRootPath'>
): string {
  if (isFolderRepo(repo) || repo.folderUpgradeGitRootPath) {
    return composeWorktreeId(repo.id, repo.path)
  }
  const wsl = parseWslUncPath(repo.path)
  return wsl
    ? composeWorktreeId(repo.id, toWindowsWslUncPath(wsl.linuxPath, wsl.distro))
    : windowsDriveSeparatorKey(composeWorktreeId(repo.id, repo.path))
}

export function isFolderWorkspaceIdForRepo(repo: Repo, worktreeId: string): boolean {
  const rootId = getRepoMainWorktreeId(repo)
  return (
    worktreeId === rootId ||
    (worktreeId.length > rootId.length &&
      worktreeId.startsWith(rootId) &&
      worktreeId.startsWith(FOLDER_WORKSPACE_INSTANCE_SEPARATOR, rootId.length))
  )
}

/** Worktree id for a checkout, spelled exactly as given: ids are never reassigned by a fold. */
export function composeWorktreeId(repoId: string, worktreePath: string): string {
  return `${repoId}${WORKTREE_ID_SEPARATOR}${worktreePath}`
}

export function getRepoIdFromWorktreeId(worktreeId: string): string {
  const separatorIdx = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
  return separatorIdx === -1 ? worktreeId : worktreeId.slice(0, separatorIdx)
}

function splitFolderWorkspaceSuffix(worktreePath: string): { path: string; suffix: string } {
  const suffixAt = worktreePath.lastIndexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
  const instanceId = worktreePath.slice(suffixAt + FOLDER_WORKSPACE_INSTANCE_SEPARATOR.length)
  if (suffixAt > 0 && /^[0-9a-f-]{36}$/.test(instanceId)) {
    return { path: worktreePath.slice(0, suffixAt), suffix: worktreePath.slice(suffixAt) }
  }
  return { path: worktreePath, suffix: '' }
}

/** Comparison only; never persist/return the key. Keep repo IDs and folder instance suffixes exact, fold only path spelling as path: selectors do (#16243). */
export function worktreeIdentityKey(worktreeId: string): string {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || !parsed.repoId || !parsed.worktreePath) {
    return worktreeId
  }
  const { path, suffix } = splitFolderWorkspaceSuffix(parsed.worktreePath)
  return `${parsed.repoId}${WORKTREE_ID_SEPARATOR}${normalizeRuntimePathForComparison(path)}${suffix}`
}

/** Preserve folder-workspace instance suffixes: several sessions share one directory and must not steal sibling PTYs. Normalize path spelling only. */
export function worktreeIdsEqual(left: string, right: string): boolean {
  if (left === right && typeof left === 'string') {
    return true
  }
  return worktreeIdentityKey(left) === worktreeIdentityKey(right)
}

export function localWorktreeIdentityKey(worktreeId: string, platform: NodeJS.Platform): string {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || !parsed.repoId || !parsed.worktreePath) {
    return worktreeId
  }
  const { path, suffix } = splitFolderWorkspaceSuffix(parsed.worktreePath)
  return `${parsed.repoId}${WORKTREE_ID_SEPARATOR}${normalizeRuntimePathForLocalPlatform(path, platform)}${suffix}`
}

/** Whether two local worktree IDs name the same checkout on `platform` (macOS NFC, Windows/WSL path syntax, Linux byte-exact). */
export function namesSameLocalWorktreePath(
  leftId: string,
  rightId: string,
  platform: NodeJS.Platform
): boolean {
  if (leftId === rightId) {
    return true
  }
  return localWorktreeIdentityKey(leftId, platform) === localWorktreeIdentityKey(rightId, platform)
}

export function splitWorktreeId(worktreeId: string): ParsedWorktreeId | null {
  const separatorIdx = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
  if (separatorIdx === -1) {
    return null
  }
  return {
    repoId: worktreeId.slice(0, separatorIdx),
    worktreePath: worktreeId.slice(separatorIdx + WORKTREE_ID_SEPARATOR.length)
  }
}

/** A folder name can end in ASCII spaces; any other outer whitespace is never part of a path. */
function endsInSpacesOnly(value: string): boolean {
  return value === value.trimStart() && /^ +$/.test(value.slice(value.trimEnd().length))
}

/** Workspace ids are trimmed, except that `repoId::/path ` keeps the spaces ending its folder name. */
export function isWorkspaceIdSpacingValid(workspaceId: string): boolean {
  if (workspaceId === workspaceId.trim()) {
    return true
  }
  const parsed = splitWorktreeId(workspaceId)
  return (
    parsed !== null &&
    parsed.repoId !== '' &&
    isRuntimePathAbsolute(parsed.worktreePath) &&
    endsInSpacesOnly(workspaceId)
  )
}

/** `path:` names a folder directly; `id:` and raw selectors carry a workspace id. */
export function isWorktreeSelectorSpacingValid(selector: string): boolean {
  if (selector === selector.trim()) {
    return true
  }
  if (selector.startsWith('path:')) {
    return endsInSpacesOnly(selector) && selector.trimEnd() !== 'path:'
  }
  return isWorkspaceIdSpacingValid(
    selector.startsWith('id:') ? selector.slice('id:'.length) : selector
  )
}

/** Drops stray outer whitespace, but not the spaces ending a selected folder's name. */
export function trimWorktreeSelector(selector: string): string {
  const value = selector.trimStart()
  return isWorktreeSelectorSpacingValid(value) ? value : value.trimEnd()
}

/** `worktreeId` with its path mapped; the repo id and a folder workspace's instance suffix stay. */
export function rewriteWorktreeIdPath(
  worktreeId: string,
  mapPath: (path: string) => string
): string {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || !parsed.repoId || !parsed.worktreePath) {
    return worktreeId
  }
  const { path, suffix } = splitFolderWorkspaceSuffix(parsed.worktreePath)
  const mapped = mapPath(path)
  return mapped === path ? worktreeId : `${parsed.repoId}${WORKTREE_ID_SEPARATOR}${mapped}${suffix}`
}

export function splitWorktreeIdForFilesystem(worktreeId: string): ParsedWorktreeId | null {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed) {
    return null
  }
  return {
    repoId: parsed.repoId,
    // Filesystem callers need the folder path without its workspace-session UUID suffix.
    worktreePath: parsed.worktreePath.replace(FOLDER_WORKSPACE_INSTANCE_SUFFIX, '')
  }
}

/** A folder project's workspace: its id ends in a workspace-instance suffix on the project's folder. */
export function isFolderWorkspaceInstanceId(worktreeId: string): boolean {
  return FOLDER_WORKSPACE_INSTANCE_SUFFIX.test(worktreeId)
}

/** Folder-project workspaces on one directory differ only by instance suffix; they share the repo and cwd. */
export function worktreeIdsShareCheckout(left: string, right: string): boolean {
  return worktreeIdsEqual(checkoutWorktreeId(left), checkoutWorktreeId(right))
}

/** A folder catalog only covers sessions in the project directory. */
export function repoCatalogCoversWorktree(
  repo: Pick<Repo, 'id' | 'path' | 'kind'>,
  worktreeId: string
): boolean {
  return (
    splitWorktreeId(worktreeId)?.repoId === repo.id &&
    (!isFolderRepo(repo) ||
      worktreeIdsShareCheckout(worktreeId, composeWorktreeId(repo.id, repo.path)))
  )
}

function checkoutWorktreeId(worktreeId: string): string {
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  return parsed ? composeWorktreeId(parsed.repoId, parsed.worktreePath) : worktreeId
}

export function getWorktreePathBasenameFromId(worktreeId: string): string | null {
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  const normalizedPath = parsed?.worktreePath.trim().replace(/[\\/]+$/g, '') ?? ''
  if (!normalizedPath) {
    return null
  }
  const basename = normalizedPath.split(/[\\/]/).findLast(Boolean)?.trim()
  return basename || null
}
