import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { splitWorktreeId } from '../id'

/** Only the path in a checkout id can own trailing spaces. */
export function normalizeWorktreeSelectorInput(input: string): string {
  const value = input.trimStart()
  const id = value.startsWith('id:') ? value.slice(3) : value
  const parsed = splitWorktreeId(id)
  return parsed?.repoId && isRuntimePathAbsolute(parsed.worktreePath) ? value : value.trimEnd()
}
