import { slackMirrorMayPost } from './slack-mirror-state'

/** Sends a change of the chat's Slack switch; false only when it surely did not take. */
export async function setSlackMirrorSwitch(args: {
  on: boolean
  /** The host's answer: whether it took the change. */
  send: () => Promise<boolean>
  /** The chat's link as the host has it now; rejects when it can't be read. */
  readBack: () => Promise<Parameters<typeof slackMirrorMayPost>[0] | null>
  /** Whether the host may have run a request that ended in this error. */
  mayHaveRun: (error: unknown) => boolean
}): Promise<boolean> {
  let unknown = false
  try {
    if (await args.send()) {
      return true
    }
  } catch (error) {
    unknown = args.mayHaveRun(error)
  }
  // A lost reply may have saved the change all the same, so the host's link decides.
  try {
    const link = await args.readBack()
    return link !== null && slackMirrorMayPost(link) === args.on
  } catch {
    return unknown
  }
}
