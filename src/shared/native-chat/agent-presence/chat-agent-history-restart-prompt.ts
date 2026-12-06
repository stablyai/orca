/** The first message a new session gets when its predecessor's session can't be resumed: the agent reads the old
 *  transcript itself, so nothing depends on the old session file still loading. Agent-facing, so not localized. */
export function chatAgentHistoryRestartPrompt(transcriptPath: string): string {
  return `Your previous session in this chat ended and can't be resumed. Its transcript is at ${transcriptPath}. Read it first, then continue where it left off.`
}
