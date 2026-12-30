import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAgentSessionId } from '../../agent-session/lifecycle/agent-session-record'
import { AGENT_SESSION_ID_MAX_LENGTH as MAX_ID_LENGTH } from '../../agent-session/agent-session-wire'
import { endsInSpacesOnly, isWorkspaceIdSpacingValid } from '../../worktree/id'

export const SessionId = lazyZodSchema(() =>
  z.string().max(MAX_ID_LENGTH).refine(isAgentSessionId, 'Invalid agent session id')
)

/** `path:` names a folder directly; `id:` and raw selectors carry a workspace id. */
function isWorktreeSelectorSpacingValid(selector: string): boolean {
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

const boundedText = (message: string, maxLength: number) =>
  z.string().min(1, message).max(maxLength, message)

export const Identifier = (message: string, maxLength = MAX_ID_LENGTH) =>
  boundedText(message, maxLength).refine((value) => value === value.trim(), message)

export const WorktreeIdentifier = lazyZodSchema(() =>
  boundedText('Invalid worktree selector', MAX_ID_LENGTH).refine(
    isWorktreeSelectorSpacingValid,
    'Invalid worktree selector'
  )
)

export const WorkspaceIdentifier = lazyZodSchema(() =>
  boundedText('Invalid workspace id', MAX_ID_LENGTH).refine(
    isWorkspaceIdSpacingValid,
    'Invalid workspace id'
  )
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
      workspaceId: WorkspaceIdentifier,
      expectedCursor: JournalCursor
    })
    .strict()
)
