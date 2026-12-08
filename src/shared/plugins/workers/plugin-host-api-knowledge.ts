import { knowledgeOpenRecordSchema } from '../../knowledge/knowledge-record-location'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { z } from 'zod'
import { spec, FRAMES_ONLY } from './plugin-host-method-spec'
import { knowledgeBindingSchema, knowledgeConfigureSchema } from '../../knowledge/knowledge-binding'
import { knowledgeQuerySchema } from '../../knowledge/knowledge-query'

/** Provisional floor for the Knowledge facade; not a stock-release claim. */
export const PLUGIN_KNOWLEDGE_SINCE = '1.4.292'

export const PLUGIN_KNOWLEDGE_API = {
  'knowledge.openRecord': spec({
    summary:
      'Opens an observed Knowledge record in Orca’s main editor, read-only. No arbitrary paths; owner views only.',
    since: 11,
    scope: 'active-workspace',
    capability: 'knowledge:read',
    mutation: true,
    surfaces: FRAMES_ONLY,
    params: knowledgeOpenRecordSchema,
    result: lazyZodSchema(() => z.strictObject({ opened: z.literal(true) }))
  }),
  'knowledge.context': spec({
    summary:
      'Reads the focused bot and its configured Knowledge folder, without creating storage. Owner views only.',
    since: 11,
    scope: 'active-workspace',
    capability: 'knowledge:read',
    mutation: false,
    surfaces: FRAMES_ONLY,
    params: lazyZodSchema(() => z.strictObject({}).optional()),
    result: lazyZodSchema(() =>
      z.strictObject({
        bot: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
        binding: knowledgeBindingSchema.nullable()
      })
    )
  }),
  'knowledge.configure': spec({
    summary:
      'Attaches the selected bot to an absolute Knowledge folder on its computer. Creates storage only when explicitly requested; never deletes existing knowledge.',
    since: 11,
    scope: 'active-workspace',
    capability: 'knowledge:configure',
    mutation: true,
    surfaces: FRAMES_ONLY,
    userActivation: true,
    params: knowledgeConfigureSchema,
    result: knowledgeBindingSchema
  }),
  'knowledge.query': spec({
    summary:
      'Browses the selected bot’s private Knowledge through bounded read-only status, ontology, inventory, lookup, search and record queries. Owner views only.',
    since: 11,
    scope: 'active-workspace',
    capability: 'knowledge:read',
    mutation: false,
    surfaces: FRAMES_ONLY,
    params: lazyZodSchema(() =>
      z.strictObject({ botId: z.string().min(1).max(200), query: knowledgeQuerySchema })
    ),
    result: lazyZodSchema(() => z.json())
  })
}
