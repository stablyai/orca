import { isExactQuietMarker } from '../../bot-quiet-result'

/** An agent's last message as a card or list shows it: '' when it is only the quiet marker. */
export function agentShownMessage(message: string | null | undefined): string {
  const text = message?.trim() ?? ''
  return isExactQuietMarker(text) ? '' : text
}
