import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathSeparators
} from '../file-access/cross-platform-path'
import { splitWorktreeId } from './id'

/** Match Windows NTFS $UpCase 1-to-1 code-unit folding so multi-char expansions (`İ` -> `i\u0307`, `ß` -> `SS`) stay distinct. */
function foldNtfsCase(value: string): string {
  let result = ''
  for (let index = 0; index < value.length; index++) {
    const ch = value[index]!
    const upper = ch.toUpperCase()
    result += upper.length === 1 ? upper : ch
  }
  return result
}

/**
 * Exact OS-aware local directory spelling key for alias matching:
 * - Windows drive/UNC: folds separators + NTFS 1-to-1 case without NFC normalization.
 * - WSL UNC: folds server/distro case + separators while preserving the byte-exact Linux tail.
 * - macOS: folds Unicode NFC/NFD normalization and duplicate/trailing slashes.
 * - Linux: byte-exact (no NFC or case folding; collapses duplicate/trailing slashes only).
 */
export function localDirectoryExactKey(worktreeId: string, platform: NodeJS.Platform): string {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || !parsed.repoId || !parsed.worktreePath) {
    return worktreeId
  }
  const rawPath = parsed.worktreePath
  if (platform === 'win32' && isWindowsAbsolutePathLike(rawPath)) {
    const slashed = normalizeRuntimePathSeparators(rawPath)
    const trimmed =
      slashed === '/' || /^[A-Za-z]:\/$/.test(slashed) ? slashed : slashed.replace(/\/+$/, '')
    const wslUnc = trimmed.match(/^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/[\s\S]*)?$/i)
    if (wslUnc) {
      return `${parsed.repoId}::/${wslUnc[1].toLowerCase()}${wslUnc[2] ?? ''}`
    }
    return `${parsed.repoId}::${foldNtfsCase(trimmed)}`
  }
  const collapsed = rawPath.includes('//') ? rawPath.replace(/\/+/g, '/') : rawPath
  const trimmed = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed
  return `${parsed.repoId}::${platform === 'darwin' ? trimmed.normalize('NFC') : trimmed}`
}

export function namesSameLocalDirectory(
  leftId: string,
  rightId: string,
  platform: NodeJS.Platform
): boolean {
  return localDirectoryExactKey(leftId, platform) === localDirectoryExactKey(rightId, platform)
}
