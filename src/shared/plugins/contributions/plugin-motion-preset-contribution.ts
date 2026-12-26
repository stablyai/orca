import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema, pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import {
  pluginFieldDoc,
  pluginPathFieldDoc,
  PLUGIN_MOTION_PRESETS_SINCE
} from '../manifest/plugin-schema-field-docs'

export const PLUGIN_MOTION_PRESET_LIMIT = 16

export const pluginMotionPresetContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          'Preset group id, unique among this plugin’s motion presets. The reserved names `constructor` and `prototype` are refused.',
          PLUGIN_MOTION_PRESETS_SINCE,
          ['magnetic-slide']
        )
      ),
      title: safePluginDisplayText(z.string().min(1).max(128)).meta(
        pluginFieldDoc('Name shown beside the motion preset.', PLUGIN_MOTION_PRESETS_SINCE, [
          'Magnetic slide'
        ])
      ),
      path: pluginRelativePathSchema.meta(
        pluginPathFieldDoc(
          'JSON motion preset file, at most 16 KiB.',
          PLUGIN_MOTION_PRESETS_SINCE,
          ['motion/magnetic-slide.json']
        )
      )
    })
    .strict()
    .meta({
      id: 'MotionPresetContribution',
      description: 'A titled declarative motion preset file.'
    })
)

export type PluginMotionPresetContribution = z.infer<typeof pluginMotionPresetContributionSchema>
