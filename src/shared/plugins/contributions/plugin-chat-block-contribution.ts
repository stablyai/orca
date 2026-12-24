import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc, pluginPathFieldDoc } from '../manifest/plugin-schema-field-docs'

export const PLUGIN_CHAT_BLOCK_SINCE = '1.4.316'
export const PLUGIN_CHAT_BLOCK_LIMIT = 16
export const PLUGIN_CHAT_BLOCK_MAX_BYTES = 2 * 1024 * 1024

export const chatBlockLanguageSchema = lazyZodSchema(() =>
  z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .refine(
      (value) => !['html', 'htm', 'mermaid', 'carousel', 'math'].includes(value),
      'reserved chat language'
    )
)

export const pluginChatBlockContributionSchema = lazyZodSchema(() =>
  z
    .strictObject({
      language: chatBlockLanguageSchema.meta(
        pluginFieldDoc(
          'Unique lower-case fence language in assistant replies. Built-in previews are reserved.',
          PLUGIN_CHAT_BLOCK_SINCE,
          ['timeline']
        )
      ),
      entry: pluginRelativePathSchema
        .refine((path) => path.endsWith('.wasm'), 'expected a .wasm file')
        .meta(
          pluginPathFieldDoc(
            'Local WebAssembly renderer, at most 2 MiB. Runs offline with only the matched block and display theme.',
            PLUGIN_CHAT_BLOCK_SINCE,
            ['timeline.wasm']
          )
        )
    })
    .meta({
      id: 'ChatBlockContribution',
      description: 'An inline preview for one native chat fence language.'
    })
)
