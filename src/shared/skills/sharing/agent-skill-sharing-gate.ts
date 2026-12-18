import type { GlobalSettings } from '../../settings/global-settings-types'

export const AGENT_SKILL_SHARING_DISABLED_CODE = 'agent_skill_sharing_disabled'

// Main cannot know the name paired Settings shows for it; the CLI names the host before discovery.
export function agentSkillSharingDisabledError(host: string): {
  message: string
  nextSteps: string[]
} {
  return {
    message: `Skill sharing is off for ${host}.`,
    nextSteps: [
      `In Orca Settings > Share Skills, select ${host} and turn on "Allow agents and the Orca CLI to publish skill links".`,
      'Run the share command again.'
    ]
  }
}

export class AgentSkillSharingDisabledError extends Error {
  readonly code = AGENT_SKILL_SHARING_DISABLED_CODE
  readonly data: { nextSteps: string[] }

  constructor() {
    const { message, nextSteps } = agentSkillSharingDisabledError('this host')
    super(message)
    this.data = { nextSteps }
    this.name = 'AgentSkillSharingDisabledError'
  }
}

export function isAgentSkillSharingEnabled(
  settings: Pick<GlobalSettings, 'agentSkillSharingEnabled'> | null | undefined
): boolean {
  return settings?.agentSkillSharingEnabled === true
}

export function assertAgentSkillSharingAllowed(isEnabled: () => boolean): void {
  if (!isEnabled()) {
    throw new AgentSkillSharingDisabledError()
  }
}
