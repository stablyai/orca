import { resolveNativeChatTranscriptAgent } from '../../native-chat-agent-support'
import { buildMuseAskAnswerKeys } from './muse-ask-answer-keys'
import {
  buildAskAnswerKeys,
  buildCodexAskAnswerKeys,
  type AskAnswerKeyGroup,
  type AskAnswerSelection
} from './native-chat-ask-answer'
import type { AskPrompt } from './native-chat-ask-types'

export function buildAskAnswerKeysForAgent(
  agent: string | null | undefined,
  prompt: AskPrompt,
  selections: AskAnswerSelection[]
): AskAnswerKeyGroup[] {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  if (transcriptAgent === 'codex') {
    return buildCodexAskAnswerKeys(prompt, selections)
  }
  if (transcriptAgent === 'muse') {
    return buildMuseAskAnswerKeys(prompt, selections)
  }
  return buildAskAnswerKeys(prompt, selections)
}
