// Window callers translate project-setting keys; hosts use English refusals.
import type {
  ProjectExecutionRuntimeRepair,
  ProjectExecutionRuntimeRepairReason
} from './project-execution-runtime'

/** A launch refused, before any spawn, because its project's runtime needs repair. */
export const PROJECT_RUNTIME_REPAIR_REQUIRED_CODE = 'project_runtime_repair_required'

export type RepairTranslate = (key: string, fallback: string, values: { value0: string }) => string

const REPAIR_WORDS: Record<ProjectExecutionRuntimeRepairReason, [key: string, english: string]> = {
  'wsl-unavailable': [
    'auto.components.settings.ProjectWindowsRuntimeSetting.wslUnavailable',
    'WSL is not available. Switch this project to Windows or repair WSL.'
  ],
  'wsl-distro-missing': [
    'auto.components.settings.ProjectWindowsRuntimeSetting.distroMissing',
    '{{value0}} is not installed in WSL. Choose an installed distro or switch this project to Windows.'
  ],
  'wsl-distro-required': [
    'auto.components.settings.ProjectWindowsRuntimeSetting.distroRequired',
    'Choose a WSL distro or switch this project to Windows.'
  ]
}

const FOLLOWS_DEFAULT: [key: string, english: string] = [
  'auto.components.settings.ProjectWindowsRuntimeSetting.followsGlobalDefault',
  'This project follows the default in Settings > Project Runtime.'
]

export function projectRuntimeRepairSentence(
  repair: Pick<ProjectExecutionRuntimeRepair, 'reason' | 'preferredRuntime'>,
  t: RepairTranslate
): string {
  const [key, english] = REPAIR_WORDS[repair.reason]
  return t(key, english, { value0: repair.preferredRuntime.distro ?? 'WSL' })
}

/** Names the global default as the setting to change when the repair came from it. */
export function projectRuntimeRepairSourceSentence(t: RepairTranslate): string {
  return t(FOLLOWS_DEFAULT[0], FOLLOWS_DEFAULT[1], { value0: '' })
}

const english: RepairTranslate = (_key, fallback, { value0 }) =>
  fallback.replace('{{value0}}', value0)

export function agentLaunchRepairRefusal(repair: ProjectExecutionRuntimeRepair): string {
  const byDefault =
    repair.source === 'global-default' ? ` ${projectRuntimeRepairSourceSentence(english)}` : ''
  return `No agent was started. ${projectRuntimeRepairSentence(repair, english)}${byDefault}`
}
