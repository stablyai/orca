import { z } from 'zod'
import { SKILL_INSTALL_PROVIDERS } from '../../skills/installation/skill-install-providers'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc, pluginPathFieldDoc } from '../manifest/plugin-schema-field-docs'

/** First release that reads `contributes.skills`. */
export const PLUGIN_SKILLS_SINCE = '1.4.313'

export const PLUGIN_SKILL_LIMIT = 16
/** Skills one plugin may place in total, across every entry that names a folder of skills. */
export const PLUGIN_SKILL_TOTAL_LIMIT = 64

/** `agent-skills` is the shared `.agents/skills` folder, which Orca always writes. */
export const PLUGIN_SKILL_SHARED_PROVIDER = 'agent-skills'
export const PLUGIN_SKILL_PROVIDERS = [
  PLUGIN_SKILL_SHARED_PROVIDER,
  ...SKILL_INSTALL_PROVIDERS.map((provider) => provider.id)
] as const

export const pluginSkillContributionSchema = lazyZodSchema(() =>
  z
    .object({
      path: pluginRelativePathSchema.meta(
        pluginPathFieldDoc(
          'A skill folder holding `SKILL.md`, or a folder whose subfolders each hold one. Each `SKILL.md` needs `name` (the folder name) and `description` frontmatter.',
          PLUGIN_SKILLS_SINCE,
          ['skills']
        )
      ),
      providers: z
        .array(z.enum(PLUGIN_SKILL_PROVIDERS))
        .min(1)
        .max(PLUGIN_SKILL_PROVIDERS.length)
        .optional()
        .meta(
          pluginFieldDoc(
            'Agents whose own skill folders also get these skills, when Orca finds them installed; `agent-skills` is the shared `.agents/skills` folder, which always gets them. Leave it out for every agent Orca finds.',
            PLUGIN_SKILLS_SINCE,
            [['agent-skills', 'claude', 'codex']]
          )
        )
    })
    .strict()
    .meta({
      id: 'SkillContribution',
      description:
        'Agent skills Orca installs, under their own names, in the global skill folders of the agents it finds on this host (so agents started outside Orca get them too) while the plugin is enabled.'
    })
)

export type PluginSkillContribution = z.infer<typeof pluginSkillContributionSchema>
