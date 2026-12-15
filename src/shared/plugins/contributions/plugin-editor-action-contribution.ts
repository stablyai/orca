import { z } from 'zod'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginCommandIdSchema } from '../manifest/plugin-manifest-fields'
import {
  pluginFieldDoc,
  PLUGIN_ACTIVE_EDITOR_SINCE as SINCE
} from '../manifest/plugin-schema-field-docs'
import { PLUGIN_PANEL_ICONS } from './plugin-panel-contribution'
import { matchPluginFile } from './plugin-file-match'
import type { PluginActiveEditor } from '../workers/plugin-host-api-workspace-context'

export const pluginEditorActionSchema = z
  .strictObject({
    command: pluginCommandIdSchema.meta(
      pluginFieldDoc("Id of this plugin's worker command.", SINCE)
    ),
    icon: z
      .enum(PLUGIN_PANEL_ICONS)
      .meta(pluginFieldDoc('Toolbar icon from the panel icon set.', SINCE, ['play'])),
    title: safePluginDisplayText(z.string().trim().min(1).max(128)).meta(
      pluginFieldDoc('Accessible name and tooltip for the action.', SINCE, ['Run file'])
    ),
    languages: z
      .array(
        z
          .string()
          .min(1)
          .max(128)
          .regex(/^[\w.+#-]+$/)
      )
      .min(1)
      .max(32)
      .optional()
      .meta(pluginFieldDoc('Editor language ids, ignoring case.', SINCE, [['python']])),
    extensions: z
      .array(
        z
          .string()
          .max(64)
          .regex(/^\.?[\w+-]+(?:\.[\w+-]+)*$/)
      )
      .min(1)
      .max(32)
      .optional()
      .meta(
        pluginFieldDoc('File extensions with or without a leading dot, ignoring case.', SINCE, [
          ['.py']
        ])
      ),
    group: pluginCommandIdSchema
      .optional()
      .meta(pluginFieldDoc('Actions in navigation appear first.', SINCE, ['navigation']))
  })
  .meta({
    id: 'EditorActionContribution',
    description:
      'A worker command on the editor toolbar. Either filter can match. Omit both to match any workspace file.'
  })

export type PluginEditorAction = z.infer<typeof pluginEditorActionSchema>

export function matchesPluginEditorAction(
  action: PluginEditorAction,
  editor: Pick<PluginActiveEditor, 'path' | 'languageId'>
): boolean {
  const { languages, extensions } = action
  if (!languages && !extensions) {
    return true
  }
  const language = editor.languageId?.toLowerCase()
  if (languages?.some((id) => id.toLowerCase() === language)) {
    return true
  }
  return (
    !!extensions &&
    !!matchPluginFile(editor.path, {
      extensions: extensions.map((ext) => (ext.startsWith('.') ? ext : `.${ext}`)),
      filenames: []
    })
  )
}
