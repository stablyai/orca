import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { PLUGIN_CHAT_APPS_SINCE, pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { isReservedPluginName } from '../installation/plugin-id-format'

/** Compiled in by dark-build-switches.cjs; no environment turns it on later. In the CLI, build-cli.mjs does it. */
declare const ORCA_CHAT_APP_PLUGINS: 'off' | 'approved' | 'main' | undefined

/** Our own trial builds only. While off, `chatApps` is a key Orca does not know, as before it existed. */
export const PLUGIN_CHAT_APPS_ENABLED =
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside those builds; a bare read throws.
  typeof ORCA_CHAT_APP_PLUGINS !== 'undefined' && ORCA_CHAT_APP_PLUGINS !== 'off'

/** Chat app plugins run without a look at Orca's list of approved ones: for their authors, in an Orca
 *  built from source with this switch, which cannot be packaged. */
export const PLUGIN_CHAT_APPS_UNCHECKED =
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- as above.
  typeof ORCA_CHAT_APP_PLUGINS !== 'undefined' && ORCA_CHAT_APP_PLUGINS === 'main'

/** The `orca/chat` contract this Orca implements. Each change of a trial gets a new name; the first
 *  released contract is the number 1. */
const CHAT_API_VERSION = 'trial-2'
export const PLUGIN_CHAT_APP_LIMIT = 8
const FIELD_LIMIT = 16
const SINCE = PLUGIN_CHAT_APPS_SINCE

/** A label a person can see. Spaces and joiners alone draw nothing, but inside a word they stay. */
const labelSchema = () =>
  safePluginDisplayText(z.string().min(1).max(120)).refine(
    (text) => /[^\s\u2800\p{Default_Ignorable_Code_Point}]/u.test(text),
    'must contain visible characters'
  )

const chatApiSchema = lazyZodSchema(() =>
  z
    .union([z.number(), z.string()])
    .refine((version) => version === CHAT_API_VERSION, {
      error: ({ input }) =>
        typeof input === 'string' && input.startsWith('trial-')
          ? `was written for the trial "${input}" of chat apps, which this Orca does not run; the plugin has to be updated`
          : typeof input === 'number' && Number.isInteger(input) && input > 0
            ? `targets chat app version ${input}, but this Orca supports only "${CHAT_API_VERSION}"; update Orca`
            : `must be "${CHAT_API_VERSION}"`
    })
    .meta({ const: CHAT_API_VERSION })
)

const fieldSchema = lazyZodSchema(() =>
  z
    .strictObject({
      key: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, 'starts with a letter; letters, digits, _ -')
        .refine((key) => !isReservedPluginName(key), 'must not be a reserved name')
        .meta(pluginFieldDoc('Key under which the plugin reads the value.', SINCE, ['token'])),
      title: labelSchema().meta(pluginFieldDoc('Label of the box.', SINCE, ['Access token'])),
      description: safePluginDisplayText(z.string().max(1000))
        .optional()
        .meta(pluginFieldDoc('Help text shown under the label.', SINCE)),
      secret: z
        .boolean()
        .optional()
        .meta(pluginFieldDoc('Hide what is typed, for tokens and passwords.', SINCE))
    })
    .meta({ id: 'ChatAppField', description: 'One box a person fills in to connect a chat app.' })
)

export type PluginChatAppField = z.infer<typeof fieldSchema>

export const pluginChatAppFieldsSchema = lazyZodSchema(() =>
  z
    .array(fieldSchema)
    .max(FIELD_LIMIT)
    .refine((fields) => new Set(fields.map((field) => field.key)).size === fields.length, {
      message: 'must not repeat a key'
    })
)

export const pluginChatAppContributionSchema = lazyZodSchema(() =>
  z
    .strictObject({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          'Chat app id, unique in this plugin; `orca.chat.register` names it.',
          SINCE,
          ['my-app']
        )
      ),
      name: labelSchema().meta(pluginFieldDoc('Name shown under Connectors.', SINCE, ['My App'])),
      chatApi: chatApiSchema.meta(
        pluginFieldDoc('Version of the `orca/chat` types the plugin is written for.', SINCE)
      ),
      fields: pluginChatAppFieldsSchema
        .optional()
        .meta(pluginFieldDoc(`What a person types in to connect. At most ${FIELD_LIMIT}.`, SINCE))
    })
    .meta({
      id: 'ChatAppContribution',
      description:
        'A chat app the worker connects to Orca. Requires `main` and the `trusted-worker` execution profile.'
    })
)
