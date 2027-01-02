import { beginPress } from '../concurrency/newest-press'
import { slackMirrorMayPost } from './slack-mirror-state'

/** Sends a change of the chat's Slack switch; false only when it surely did not take and no later press chose the opposite. */
export async function setSlackMirrorSwitch(args: {
  chat: { hostId: string; botId: string; sessionId: string }
  on: boolean
  /** The host's answer: whether it took the change. */
  send: () => Promise<boolean>
  /** The chat's link as the host has it now; rejects when it can't be read. */
  readBack: () => Promise<Parameters<typeof slackMirrorMayPost>[0] | null>
  /** `lost`: the host may have run it. */
  failureOf: (error: unknown) => 'unsent' | 'refused' | 'lost'
}): Promise<boolean> {
  const { hostId, botId, sessionId } = args.chat
  const isStillWanted = beginPress(
    JSON.stringify(['slackMirror', hostId, botId, sessionId]),
    args.on
  )
  let lost = false
  try {
    if (await args.send()) {
      return true
    }
  } catch (error) {
    const failure = args.failureOf(error)
    lost = failure === 'lost'
    if (failure === 'unsent') {
      // Offline this read waits for the reconnect, so the answer doesn't.
      void args.readBack().catch(() => {})
      return !isStillWanted()
    }
  }
  // A lost reply may have saved the change all the same, so the host's link decides.
  try {
    const link = await args.readBack()
    return (link !== null && slackMirrorMayPost(link) === args.on) || !isStillWanted()
  } catch {
    return lost || !isStillWanted()
  }
}
