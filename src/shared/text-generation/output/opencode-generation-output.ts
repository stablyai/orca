import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { textGenerationFailure } from '../text-generation-failure-copy'

const eventSchema = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    part: z.object({ id: z.string().optional(), text: z.string().optional() }).optional(),
    error: z
      .object({
        name: z.string().optional(),
        message: z.string().optional(),
        data: z.object({ message: z.string().optional() }).optional()
      })
      .optional()
  })
)

/** `errorCode` marks Orca's own parse failures; an uncoded `error` is the agent's text. */
export type GenerationOutputParse =
  | { ok: true; text: string }
  | { ok: false; error: string; errorCode?: string }

function nonEmptyText(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

export function parseOpenCodeGenerationOutput(stdout: string): GenerationOutputParse {
  const parts = new Map<string | symbol, string>()
  for (const line of stdout.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) {
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return { ok: false, ...textGenerationFailure('openCodeInvalidEvents') }
    }
    const parsed = eventSchema.safeParse(value)
    if (!parsed.success) {
      return { ok: false, ...textGenerationFailure('openCodeInvalidEvents') }
    }
    const event = parsed.data
    if (event.type === 'step_start') {
      parts.clear()
    }
    if (event.type === 'error') {
      return {
        ok: false,
        error:
          nonEmptyText(event.error?.data?.message) ??
          nonEmptyText(event.error?.message) ??
          nonEmptyText(event.error?.name) ??
          'OpenCode reported an error.'
      }
    }
    if (event.type === 'text' && event.part?.text !== undefined) {
      parts.set(event.part.id || Symbol(), event.part.text)
    }
  }
  return { ok: true, text: [...parts.values()].join('\n') }
}
