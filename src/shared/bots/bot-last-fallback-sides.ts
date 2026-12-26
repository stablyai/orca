// How a bot's last fallback names its two sides: the agent, and the model and effort it ran.
import type { BotLastFallback } from './core/bot-record-schemas'

const side = (agent: string, model?: string, effort?: string): string =>
  model ? `${agent} (${effort ? `${model}, ${effort}` : model})` : agent

/** Each side as `agent (model, effort)`, or the agent alone on its default model. */
export function botLastFallbackSides(
  last: BotLastFallback,
  label: (agent: BotLastFallback['from']) => string = (agent) => agent
): { from: string; to: string } {
  return {
    from: side(label(last.from), last.fromModel, last.fromEffort),
    to: side(label(last.to), last.toModel, last.toEffort)
  }
}
