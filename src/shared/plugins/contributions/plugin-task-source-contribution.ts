/** Local patch (item 188): `contributes.taskSources` ships as a declarative contribution point. */
import { z, type RefinementCtx } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema, pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'

/** First release that reads `contributes.taskSources`. */
export const PLUGIN_TASK_SOURCES_SINCE = '1.4.329'
const SINCE = PLUGIN_TASK_SOURCES_SINCE

export const PLUGIN_TASK_SOURCE_LIMIT = 8

const PLUGIN_TASK_SOURCE_TYPES = ['http', 'worker'] as const

export const PLUGIN_TASK_SOURCE_API_VERSIONS = ['v1'] as const

export const pluginTaskSourceContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          'Task source id, kebab-case, unique among this plugin’s task sources.',
          SINCE,
          ['matter']
        )
      ),
      type: z
        .enum(PLUGIN_TASK_SOURCE_TYPES)
        .meta(
          pluginFieldDoc(
            'How Orca reaches the source: `http` for a declared remote service, `worker` for one the plugin’s `main` worker fills.',
            SINCE,
            ['http']
          )
        ),
      name: safePluginDisplayText(z.string().min(1).max(128)).meta(
        pluginFieldDoc('Display name shown beside the source in Tasks.', SINCE, ['Matter'])
      ),
      apiVersion: z
        .enum(PLUGIN_TASK_SOURCE_API_VERSIONS)
        .meta(
          pluginFieldDoc('Task source contract version this declaration targets.', SINCE, ['v1'])
        ),
      entry: pluginRelativePathSchema
        .optional()
        .meta(
          pluginFieldDoc(
            'Worker module for a `worker` task source, relative to the plugin root. Ignored for `http`.',
            SINCE,
            ['dist/task-source.mjs']
          )
        ),
      description: safePluginDisplayText(z.string().max(256))
        .optional()
        .meta(pluginFieldDoc('One line shown in plugin reviews and settings.', SINCE))
    })
    .strict()
    .superRefine((source, ctx) => {
      if (source.type === 'worker' && source.entry === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['entry'],
          message: 'a worker task source needs an entry'
        })
      } else if (source.type === 'http' && source.entry !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['entry'],
          message: 'an http task source takes no entry'
        })
      }
    })
    .meta({
      id: 'TaskSourceContribution',
      description:
        'A task source Orca lists beside its built-in providers. Declarative data; a `worker` source runs in the plugin’s trusted worker.'
    })
)

export function validatePluginTaskSources(
  contributes: { taskSources: readonly { id: string }[] },
  ctx: RefinementCtx
): void {
  const ids = new Set<string>()
  for (const [index, source] of contributes.taskSources.entries()) {
    if (ids.has(source.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'taskSources', index],
        message: `duplicate taskSources id: ${source.id}`
      })
    }
    ids.add(source.id)
  }
}
