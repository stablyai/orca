import type { GlobalSettings } from '../../settings/global-settings-types'

export const AGENT_SKILL_SHARING_DISABLED_CODE = 'agent_skill_sharing_disabled'

/** Names a headless server and the Settings step there; null (a desktop) keeps the device-wide wording. */
export function agentSkillSharingDisabledError(server: string | null): {
  message: string
  nextSteps: string[]
} {
  if (server === null) {
    return {
      message: 'Publishing skill links from agents and the Quibo CLI is off for this device.',
      nextSteps: [
        'Open Settings → Share Skills in the Quibo desktop app on this device.',
        'Turn on "Allow agents and the Quibo CLI to publish skill links".',
        'Run the share command again.'
      ]
    }
  }
  return {
    message: `Skill sharing is off for ${server}.`,
    nextSteps: [
      `In Quibo Settings > Share Skills, select ${server} and turn on "Allow agents and the Quibo CLI to publish skill links".`,
      'Run the command again.'
    ]
  }
}

export class AgentSkillSharingDisabledError extends Error {
  readonly code = AGENT_SKILL_SHARING_DISABLED_CODE
  readonly data: { nextSteps: string[] }

  constructor(server: string | null) {
    const { message, nextSteps } = agentSkillSharingDisabledError(server)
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

export function assertAgentSkillSharingAllowed(
  isEnabled: () => boolean,
  server: string | null
): void {
  if (!isEnabled()) {
    throw new AgentSkillSharingDisabledError(server)
  }
}
