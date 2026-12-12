import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

import { pluginIdSchema } from '../manifest/plugin-manifest-fields'

const subjectId = lazyZodSchema(() => z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/))

const contextSchema = lazyZodSchema(() =>
  z.strictObject({
    kind: z.enum(['bot', 'chat']),
    hostId: subjectId,
    id: subjectId
  })
)

export const pluginAppThemeRulesSchema = lazyZodSchema(() =>
  z
    .strictObject({
      anchor: pluginIdSchema,
      fallback: pluginIdSchema.optional(),
      rules: z.array(z.strictObject({ context: contextSchema, theme: pluginIdSchema })).max(200)
    })
    .refine(
      ({ rules }) =>
        new Set(
          rules.map(({ context }) => JSON.stringify([context.kind, context.hostId, context.id]))
        ).size === rules.length,
      'each context may appear once'
    )
)

export type PluginAppThemeRules = z.infer<typeof pluginAppThemeRulesSchema>
export type PluginAppThemeContext = z.infer<typeof contextSchema>
