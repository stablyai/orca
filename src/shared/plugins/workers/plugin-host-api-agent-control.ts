import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Release floor of the `agent:control` capability; its methods are proposed until promoted. */
export const PLUGIN_AGENT_CONTROL_SINCE = '1.4.303'

const agentConversationCommandParams = lazyZodSchema(() =>
  z.strictObject({
    /** The chat's pane, as `agent.status.changed` names it. */
    paneKey: z.string().min(1).max(2048)
  })
)
const agentConversationCommandResult = lazyZodSchema(() =>
  z.object({
    /** `done`: the clear committed. `unconfirmed`: Orca took it but can't confirm it finished: a
     *  compaction that started or queued behind a turn, or an outcome not known yet. `refused`:
     *  nothing in the conversation changed, because the chat was busy (working, waiting on a
     *  prompt, running background tasks), has no /compact, or the agent rejected the command; a
     *  refused clear may already have stopped the chat's agent. The reason goes to the log. */
    status: z.enum(['done', 'unconfirmed', 'refused'])
  })
)

/** A chat's own /clear and /compact, for plugins that manage a conversation's context. */
export const PLUGIN_AGENT_CONTROL_API = {
  'agent.clear': spec({
    summary:
      "Clears a chat agent's conversation in place, as typing /clear in it does: same tab and Orca session, a new conversation after a Context cleared divider. Never shows or focuses the chat. A busy chat refuses it. Chats only; `action_failed` for a terminal's or unknown pane.",
    since: 10,
    proposed: true,
    scope: 'any-workspace',
    capability: 'agent:control',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: agentConversationCommandParams,
    result: agentConversationCommandResult
  }),
  'agent.compact': spec({
    summary:
      "Compacts a chat agent's conversation, as typing /compact in it does; `unconfirmed`, since it finishes later in the chat. A working chat queues it behind the current turn, as its composer does. A chat waiting on a prompt or running background tasks, or an agent Orca has no /compact for, refuses it. Chats only.",
    since: 10,
    proposed: true,
    scope: 'any-workspace',
    capability: 'agent:control',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: agentConversationCommandParams,
    result: agentConversationCommandResult
  })
}
