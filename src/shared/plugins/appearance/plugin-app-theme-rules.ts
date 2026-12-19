import { z } from 'zod'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../execution-host/execution-host'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'

const subjectId = lazyZodSchema(() => z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/))
const encodedHostId = /^(?:local|(?:ssh|runtime):(?:[a-zA-Z0-9._!~*'()-]|%[0-9A-F]{2})+)$/
const hostId = lazyZodSchema(() =>
  z
    .string()
    .max(128)
    .refine((id) => {
      if (!encodedHostId.test(id)) {
        return false
      }
      const host = parseExecutionHostId(id)
      switch (host?.kind) {
        case 'local':
          return id === host.id
        case 'ssh':
          return id === toSshExecutionHostId(host.targetId)
        case 'runtime':
          return id === toRuntimeExecutionHostId(host.environmentId)
        case undefined:
          return false
      }
    }, 'must be a canonical execution host ID')
)

const contextSchema = lazyZodSchema(() =>
  z.strictObject({
    kind: z.enum(['bot', 'chat']),
    hostId,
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
