import type {
  SelectionOperation,
  SelectionOutcome
} from './structured-agent-session-selection-operations'

const isChatOnlyModel = (operation: SelectionOperation) =>
  operation.key === 'model' && operation.adoptsModel === false

/** This-chat-only model picks in one chat, oldest first, that no newer accepted model pick replaced.
 * A refused or superseded one drops out, so the chat falls back to the pick before it. A refused or
 * unanswered plain switch drops none: the chat stays on its this-chat-only model. */
export function createStructuredSessionChatOnlyModel(
  /** Remembers the model as the new-chat model, without a host write. */
  makeNewChatModel: (model: string) => void
) {
  let picks: { identity: number; model: string; accepted: boolean }[] = []
  return {
    /** True while value picks in this chat must not adopt their model. */
    active: () => picks.length > 0,
    issued(operation: SelectionOperation): void {
      if (isChatOnlyModel(operation)) {
        picks.push({ identity: operation.identity, model: operation.value, accepted: false })
      }
    },
    settled(operation: SelectionOperation, outcome: SelectionOutcome): void {
      if (operation.key !== 'model') {
        return
      }
      if (outcome.kind === 'accepted') {
        // The chat now runs this model, so older picks no longer apply.
        picks = picks.filter((pick) => pick.identity >= operation.identity)
        const accepted = picks.find((pick) => pick.identity === operation.identity)
        if (accepted) {
          accepted.accepted = true
        }
      } else if (outcome.kind !== 'unknown') {
        picks = picks.filter((pick) => pick.identity !== operation.identity)
      }
    },
    /** Makes the latest pick the new-chat model once the chat runs it, and says whether it did.
     * Before then, or for another model, nothing is saved, so an unconfirmed switch cannot become
     * the default. */
    adopt(model: string): boolean {
      const latest = picks.at(-1)
      if (latest?.accepted !== true || latest.model !== model) {
        return false
      }
      picks = []
      makeNewChatModel(model)
      return true
    },
    clear(): void {
      picks = []
    }
  }
}
