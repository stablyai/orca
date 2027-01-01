import { agentJournalToolCallLifecycle } from '../../agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  isToolCallBlock,
  type NativeChatToolCallBlock,
  type NativeChatToolResultBlock
} from '../native-chat-types'
import { diffForToolCallRow } from './native-chat-diff'
import { toolWebSearchResults, type NativeChatWebSearchResult } from './native-chat-tool-identity'
import {
  nativeChatToolLineLabel,
  type NativeChatToolLineLabel
} from './native-chat-tool-line-label'
import { nativeChatToolOutputText } from './native-chat-tool-output'
import { sliceAtGraphemeCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

type NativeChatToolLineView = {
  call: NativeChatToolCallBlock | undefined
  label: NativeChatToolLineLabel | null
  /** What the row opens to: a call's paired result, or a lone result itself. */
  body: NativeChatToolResultBlock | undefined
  /** A lone result's first line, its row's only words. */
  resultPreview: string
  failed: boolean
  /** Link-safe hits only, so unsafe-only results do not open an empty panel. */
  results: NativeChatWebSearchResult[]
  hasDetail: boolean
}

const NO_SEARCH_RESULTS: NativeChatWebSearchResult[] = []

export function nativeChatToolLineView(
  block: NativeChatToolCallBlock | NativeChatToolResultBlock,
  result: NativeChatToolResultBlock | undefined,
  hasDiffRow: boolean
): NativeChatToolLineView {
  const call = isToolCallBlock(block) ? block : undefined
  const label = call ? nativeChatToolLineLabel(call, result) : null
  const resultBlock = call ? result : block.type === 'tool-result' ? block : undefined
  // A read that returned only an image has no text to open.
  const body = label?.verb === 'read' && !resultBlock?.output.trim() ? undefined : resultBlock
  // A call the reader stopped was cut short, not failed.
  const lifecycle = call ? agentJournalToolCallLifecycle(call) : null
  const failed = lifecycle === 'failed' || (lifecycle !== 'interrupted' && body?.isError === true)
  const results = call ? toolWebSearchResults(call.webSearchResults) : NO_SEARCH_RESULTS
  // An edit that has not landed has no output yet, but the change it proposes is worth opening.
  const hasDetail =
    body !== undefined ||
    label?.commandDetail != null ||
    results.length > 0 ||
    (call !== undefined && diffForToolCallRow(call, hasDiffRow) !== null)
  let resultPreview = ''
  if (!call && body) {
    const firstLine = nativeChatToolOutputText(body.output).trimStart().split('\n', 1)[0]
    resultPreview = firstLine ? sliceAtGraphemeCodeUnitLimit(firstLine, 80) : ''
  }
  return { call, label, body, resultPreview, failed, results, hasDetail }
}
