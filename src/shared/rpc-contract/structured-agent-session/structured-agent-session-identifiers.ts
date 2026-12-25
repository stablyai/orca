import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAgentSessionId } from '../../agent-session/lifecycle/agent-session-record'
import { AGENT_SESSION_ID_MAX_LENGTH as MAX_ID_LENGTH } from '../../agent-session/agent-session-wire'
import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'

export const SessionId = lazyZodSchema(() =>
  z.string().max(MAX_ID_LENGTH).refine(isAgentSessionId, 'Invalid agent session id')
)

/** Trailing spaces that belong to a filesystem name; leading whitespace stays invalid. */
function trailingSpaceIdentity(value: string): string | null {
  if (value !== value.trimStart()) {
    return null
  }
  const withoutTrailingSpaces = value.replace(/ +$/, '')
  if (
    withoutTrailingSpaces.length === 0 ||
    withoutTrailingSpaces === value ||
    withoutTrailingSpaces !== withoutTrailingSpaces.trimEnd()
  ) {
    return null
  }
  return withoutTrailingSpaces
}

/** `repo::path` ids keep a trailing space that belongs to the absolute path after `::`. */
function hasAbsolutePathAfterSeparator(value: string): boolean {
  const separator = value.indexOf('::')
  return separator > 0 && isRuntimePathAbsolute(value.slice(separator + 2))
}

/** Prefixed selectors other than `id:` / `path:` are not filesystem identities. */
function isNonPathSelectorPrefix(value: string): boolean {
  return (
    value.startsWith('folder:') ||
    value.startsWith('name:') ||
    value.startsWith('branch:') ||
    value.startsWith('identity:') ||
    value.startsWith('issue:') ||
    value.startsWith('pty:')
  )
}

function isRawPathBearingWorktreeId(value: string): boolean {
  return !isNonPathSelectorPrefix(value) && hasAbsolutePathAfterSeparator(value)
}

/** Path-bearing selectors keep a trailing space that belongs to the filesystem name. */
function isPathBearingWorktreeSelector(value: string): boolean {
  const withoutTrailingSpaces = trailingSpaceIdentity(value)
  if (withoutTrailingSpaces === null) {
    return false
  }
  if (withoutTrailingSpaces.startsWith('path:')) {
    return withoutTrailingSpaces.length > 'path:'.length
  }
  // Pending chat catalog reads send the raw repo::path id; `id:` wraps the same identity.
  const worktreeId = withoutTrailingSpaces.startsWith('id:')
    ? withoutTrailingSpaces.slice('id:'.length)
    : withoutTrailingSpaces
  return isRawPathBearingWorktreeId(worktreeId)
}

function isPathBearingWorkspaceId(value: string): boolean {
  const withoutTrailingSpaces = trailingSpaceIdentity(value)
  return withoutTrailingSpaces !== null && isRawPathBearingWorktreeId(withoutTrailingSpaces)
}

export const Identifier = (message: string, maxLength = MAX_ID_LENGTH) =>
  z
    .string()
    .min(1, message)
    .max(maxLength, message)
    .refine(
      (value) =>
        value === value.trim() ||
        (message === 'Invalid worktree selector' && isPathBearingWorktreeSelector(value)) ||
        (message === 'Invalid workspace id' && isPathBearingWorkspaceId(value)),
      message
    )

export const JournalCursor = lazyZodSchema(() =>
  z
    .object({
      epoch: Identifier('Invalid journal epoch'),
      sequence: z.number().int().nonnegative()
    })
    .strict()
)

export const ContinuationContextParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      workspaceId: Identifier('Invalid workspace id'),
      expectedCursor: JournalCursor
    })
    .strict()
)
