import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginIdSchema, pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc, pluginPathFieldDoc } from '../manifest/plugin-schema-field-docs'

export const PLUGIN_LANGUAGE_SERVERS_SINCE = '1.4.277'
export const PLUGIN_LANGUAGE_DIAGNOSTICS_SINCE = '1.4.278'
export const PLUGIN_LANGUAGE_SERVER_LIMIT = 8

const since = PLUGIN_LANGUAGE_SERVERS_SINCE
const MAX_DOCUMENT_MAPPINGS = 32

export const pluginLanguageServerContributionSchema = lazyZodSchema(() =>
  z
    .strictObject({
      id: pluginIdSchema.meta(
        pluginFieldDoc('Language server id, unique within the plugin.', since)
      ),
      documents: z
        .record(
          z
            .string()
            .regex(/^\.[a-z0-9]+$/)
            .max(32),
          z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .max(64)
        )
        .refine((value) => {
          const count = Object.keys(value).length
          return count >= 1 && count <= MAX_DOCUMENT_MAPPINGS
        })
        .meta({
          ...pluginFieldDoc(
            'File extensions and the LSP language id to send for each extension.',
            since,
            [{ '.ts': 'typescript', '.tsx': 'typescriptreact' }]
          ),
          minProperties: 1,
          maxProperties: MAX_DOCUMENT_MAPPINGS
        }),
      diagnostics: z
        .boolean()
        .optional()
        .meta(
          pluginFieldDoc(
            'Run LSP pull diagnostics automatically for open editor documents.',
            PLUGIN_LANGUAGE_DIAGNOSTICS_SINCE
          )
        ),
      command: pluginRelativePathSchema.meta(
        pluginPathFieldDoc(
          'Executable for the standard I/O language server. Runs with workspace access.',
          since,
          ['bin/tsc']
        )
      ),
      args: z
        .array(
          z
            .string()
            .max(4096)
            .refine((value) => !value.includes('\0'))
        )
        .max(32)
        .optional()
        .meta(
          pluginFieldDoc('Literal arguments passed to the executable without a shell.', since, [
            ['--lsp', '--stdio']
          ])
        )
    })
    .meta({
      id: 'LanguageServerContribution',
      description: 'A stdio language server for workspace code navigation and diagnostics.'
    })
)

export type PluginLanguageServerContribution = z.infer<
  typeof pluginLanguageServerContributionSchema
>
