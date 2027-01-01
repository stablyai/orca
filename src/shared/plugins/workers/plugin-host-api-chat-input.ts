import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { FRAMES_ONLY, spec } from './plugin-host-method-spec'
import { PLUGIN_HOST_TEXT_MAX_LENGTH } from './plugin-host-api-workspace-methods'

const chatInsertInputParams = lazyZodSchema(() =>
  z.union([
    z.strictObject({ text: z.string().min(1).max(PLUGIN_HOST_TEXT_MAX_LENGTH) }),
    /** The skill's name without a `/` or `$`: each agent spells it its own way. */
    z.strictObject({
      skill: z
        .string()
        .regex(/^[^\s/$][^\s/]*$/u)
        .max(256)
    })
  ])
)
const chatInsertInputResult = lazyZodSchema(() => z.object({ inserted: z.enum(['text', 'skill']) }))

export const PLUGIN_CHAT_INPUT_API = {
  'chat.insertInput': spec({
    summary:
      "Inserts at the caret in the front chat and focuses the message box. Pass either `text` (1–4096 characters) or `skill` (1–256 characters, no whitespace, slash or leading `$`). Never sends or returns the draft. A unique match inserts the native pill (`inserted: 'skill'`). An ambiguous or slow lookup types the name with the picker open (`inserted: 'text'`). A missing skill or blocked input returns `action_failed`. No front chat or a change of draft returns `unavailable`. Requires a fresh click or key press in a desktop panel or editor.",
    since: 12,
    scope: 'desktop',
    capability: 'chat:input',
    userActivation: true,
    mutation: true,
    surfaces: FRAMES_ONLY,
    params: chatInsertInputParams,
    result: chatInsertInputResult
  })
}
