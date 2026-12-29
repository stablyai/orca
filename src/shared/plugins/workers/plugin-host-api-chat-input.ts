import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { FRAMES_ONLY, spec } from './plugin-host-method-spec'
import { PLUGIN_HOST_TEXT_MAX_LENGTH } from './plugin-host-api-workspace-methods'

/** Release floor of the `chat:input` capability; its method is proposed until promoted. */
export const PLUGIN_CHAT_INPUT_SINCE = '1.4.327'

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
      "Puts `text`, or the skill named `skill`, at the caret of the chat in front, as typing or picking it there does, and focuses that message box. Never sends, and never reports what the box holds. `inserted` is `skill` for a skill's pill; when the chat takes too long to list its skills, lists several by that name, or does not know yet whether the name is a skill or a command, it is typed with the skill menu open (`text`). `action_failed` when the chat lists no such skill, `unavailable` when no single chat's message box can take input. Needs a click or key press in the frame; desktop app only.",
    since: 10,
    proposed: true,
    scope: 'desktop',
    capability: 'chat:input',
    userActivation: true,
    mutation: true,
    surfaces: FRAMES_ONLY,
    params: chatInsertInputParams,
    result: chatInsertInputResult
  })
}
