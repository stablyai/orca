import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { normalizeAgentProviderSession } from '../../agent-session/lifecycle/agent-session-resume'
import {
  isHintResumableAgent,
  isHintSessionId,
  type PaneResumeHint
} from '../../agent-session/lifecycle/resume/pane-resume-hint'

// A client's saved conversation for the pane, which the host resumes only when it holds none.
// Only the agent and session id cross: the host starts it in the pane's own cwd.
export const SessionTabResumeHint = lazyZodSchema(() =>
  z.object({
    agent: z.custom<PaneResumeHint['agent']>(isHintResumableAgent, {
      message: 'Unknown agent preset'
    }),
    providerSession: z.object({
      key: z.enum(['session_id', 'conversation_id']),
      id: z
        .string()
        .min(1)
        .max(512)
        .refine(
          (id) =>
            isHintSessionId(id) &&
            normalizeAgentProviderSession({ key: 'session_id', id })?.id === id,
          'invalid session id'
        )
    })
  })
)
