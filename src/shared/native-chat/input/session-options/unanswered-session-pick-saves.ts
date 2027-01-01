import type { NativeChatSessionOptionSettingsMutation } from '../native-chat-session-options'

type SavedPicks = Extract<NativeChatSessionOptionSettingsMutation, { type: 'apply-picks' }>

// In the order they were sent.
const unanswered = new Set<{ host: unknown; save: SavedPicks; replaced: boolean }>()

/** Starts one save. Its answer goes to the returned function, which tells whether a later save on the same host has already taken its place. */
export function beginSessionPickSave(host: unknown, save: SavedPicks): (saved: boolean) => boolean {
  const entry = { host, save, replaced: false }
  unanswered.add(entry)
  return (saved) => {
    for (const earlier of unanswered) {
      if (!saved || earlier === entry) {
        break
      }
      earlier.replaced ||= earlier.host === host && replaces(save, earlier.save)
    }
    unanswered.delete(entry)
    return entry.replaced
  }
}

function replaces(later: SavedPicks, earlier: SavedPicks): boolean {
  return (
    later.agent === earlier.agent &&
    later.sessionId === earlier.sessionId &&
    earlier.picks.every((old) =>
      later.picks.some(
        (pick) =>
          pick.optionId === old.optionId &&
          // Every option but the model itself is stored per model.
          (old.optionId === 'model' || pick.modelId === old.modelId)
      )
    )
  )
}
