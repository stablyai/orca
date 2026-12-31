import type { NativeChatSessionOptionSettingsMutation } from '../native-chat-session-options'

type SavedPicks = Extract<NativeChatSessionOptionSettingsMutation, { type: 'apply-picks' }>

// In the order they were sent.
const unanswered = new Set<{ save: SavedPicks; replaced: boolean }>()

/** Starts one save. Its answer goes to the returned function, which tells whether a later save has already taken its place. */
export function beginSessionPickSave(save: SavedPicks): (saved: boolean) => boolean {
  const entry = { save, replaced: false }
  unanswered.add(entry)
  return (saved) => {
    for (const earlier of unanswered) {
      if (!saved || earlier === entry) {
        break
      }
      earlier.replaced ||= replaces(save, earlier.save)
    }
    unanswered.delete(entry)
    return entry.replaced
  }
}

function replaces(later: SavedPicks, earlier: SavedPicks): boolean {
  return (
    later.agent === earlier.agent &&
    later.sessionId === earlier.sessionId &&
    earlier.picks.every(({ optionId }) =>
      later.picks.some(
        (pick) =>
          pick.optionId === optionId ||
          // Any option of a model saves that model with it.
          (optionId === 'model' && pick.adoptModelAsLaunchDefault !== false)
      )
    )
  )
}
