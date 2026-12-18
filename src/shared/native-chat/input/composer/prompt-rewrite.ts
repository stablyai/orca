import type { TextGenerationFailureFields } from '../../../text-generation/text-generation-failure-copy'

export const MAX_REWRITE_LENGTH = 8000

export type PromptRewriteRequest = { id: string; text: string; agent: string }
export type PromptRewriteResult =
  | { status: 'ready'; text: string }
  | { status: 'canceled' | 'invalid' | 'busy' }
  | ({ status: 'failed' } & TextGenerationFailureFields)

export function promptRewriteRange(draft: string, start: number, end: number) {
  const offset = start === end ? 0 : start
  const selected = start === end ? draft : draft.slice(start, end)
  const text = selected.trim()
  const from = offset + selected.length - selected.trimStart().length
  return { from, to: from + text.length, text }
}

export function canRewritePrompt(text: string): boolean {
  return (
    text.length <= MAX_REWRITE_LENGTH &&
    !!text.trim() &&
    !text.trimStart().startsWith('/') &&
    !text.includes('\uFFFC') &&
    !text.includes(String.fromCharCode(0)) &&
    !/\r(?!\n)|\]\((?:orca-image|orca-paste|bot|bot-chat):| \(Orca agent /u.test(text)
  )
}

export function cleanPromptRewriteOutput(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim()
}
