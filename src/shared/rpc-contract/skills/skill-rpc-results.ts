import type {
  BundledSkillInstallResult,
  BundledSkillPlan
} from '../../skills/bundled/bundled-skill-plan'
import type {
  SkillDeletePlan,
  SkillDeleteResult
} from '../../skills/deletion/skill-delete-contract'

export type SkillRpcResults = {
  'skills.autoUpdateBundledOrca': BundledSkillInstallResult
  'skills.delete': SkillDeleteResult
  'skills.executeBundledOrca': BundledSkillInstallResult
  'skills.planBundledOrca': BundledSkillPlan
  'skills.previewDelete': SkillDeletePlan
}
