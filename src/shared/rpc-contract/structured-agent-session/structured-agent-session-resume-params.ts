import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { Identifier, SessionId } from './structured-agent-session-identifiers'

/** Identity only: derive transcript/account paths host-side so clients cannot choose imported files or credential directories. */
export const ResumeSource = lazyZodSchema(() =>
  z
    .object({
      providerSessionId: Identifier('Invalid provider session id'),
      cliSource: z
        .object({
          workspaceId: Identifier('Invalid workspace id'),
          paneKey: Identifier('Invalid pane key')
        })
        .strict()
        .optional()
    })
    .strict()
)

/** Native-history fork: the host resolves the provider cut from the source chat's own transcript. */
export const ForkSource = lazyZodSchema(() =>
  z.object({ sessionId: SessionId, throughItemId: Identifier('Invalid fork item id') }).strict()
)

/** Cross-model handoff lineage; gate strict creates on agentSession.create.continued-from.v1. */
export const ContinuedFromSource = lazyZodSchema(() => z.object({ sessionId: SessionId }).strict())

/** A chat starts fresh, resumes a provider conversation, forks, or continues from a prior chat. */
export const SOURCE_FIELDS = {
  resumeFrom: ResumeSource.optional(),
  forkFrom: ForkSource.optional(),
  continuedFrom: ContinuedFromSource.optional()
}

/** createSupport's resume question, sent only to hosts advertising
 *  agent-session.structured.resume-writer-admission.v1: does another terminal run the conversation,
 *  apart from the panes the client closes before create? */
export const ResumeWriterAdmission = lazyZodSchema(() =>
  z
    .object({
      providerSessionId: Identifier('Invalid provider session id'),
      closingPaneKeys: z.array(Identifier('Invalid pane key')).max(256).optional()
    })
    .strict()
)
