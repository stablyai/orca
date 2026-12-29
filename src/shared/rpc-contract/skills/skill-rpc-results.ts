import type {
  BundledSkillInstallResult,
  BundledSkillPlan
} from '../../skills/bundled/bundled-skill-plan'
import type {
  SkillDeletePlan,
  SkillDeleteResult
} from '../../skills/deletion/skill-delete-contract'
import type { SkillFilePreview } from '../../skills/discovery/skills'
import type { AgentSkillShareOperation } from '../../skills/sharing/agent-skill-sharing-contract'

export type SkillRpcResults = {
  'skills.autoUpdateBundledOrca': BundledSkillInstallResult
  'skills.delete': SkillDeleteResult
  'skills.executeBundledOrca': BundledSkillInstallResult
  'skills.planBundledOrca': BundledSkillPlan
  'skills.previewDelete': SkillDeletePlan
  'skills.previewFile': SkillFilePreview
  'skills.share': AgentSkillShareOperation
  'skills.uploadChunk': { acknowledgedOffset: number }
}
