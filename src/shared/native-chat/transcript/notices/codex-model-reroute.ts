import { MAX_CONTEXT_MODEL_ID_CHARS } from '../../../agent-session/conversation-context/agent-session-context-usage'
import { labelFromModelId } from '../../../agent-session/options/model-catalog/model-id-label'
import type { NativeChatTextBlock } from '../../native-chat-types'

export const CODEX_MODEL_REROUTE_FRAME_KIND = 'notification:model/rerouted'
export const CODEX_MODEL_REROUTE_COPY = 'Codex switched models: {{from}} → {{to}}.'

export type CodexModelReroute = { from: string; to: string }

function modelOf(value: unknown): string | null {
  const model = typeof value === 'string' ? value.trim() : ''
  return model && model.length <= MAX_CONTEXT_MODEL_ID_CHARS ? model : null
}

export function readCodexModelReroute(value: unknown): CodexModelReroute | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const from = modelOf('fromModel' in value ? value.fromModel : null)
  const to = modelOf('toModel' in value ? value.toModel : null)
  return from && to && from !== to ? { from, to } : null
}

export function readCodexModelRerouteFrame(
  frame: NativeChatTextBlock['providerFrame']
): CodexModelReroute | null {
  if (
    frame?.provider !== 'codex' ||
    frame.kind !== CODEX_MODEL_REROUTE_FRAME_KIND ||
    frame.payload.truncated
  ) {
    return null
  }
  try {
    return readCodexModelReroute(JSON.parse(frame.payload.head))
  } catch {
    return null
  }
}

export function codexModelRerouteLabels(reroute: CodexModelReroute): CodexModelReroute {
  return {
    from: labelFromModelId(reroute.from) || reroute.from,
    to: labelFromModelId(reroute.to) || reroute.to
  }
}

export function codexModelRerouteText(reroute: CodexModelReroute): string {
  const labels = codexModelRerouteLabels(reroute)
  return CODEX_MODEL_REROUTE_COPY.replace('{{from}}', () => labels.from).replace(
    '{{to}}',
    () => labels.to
  )
}
