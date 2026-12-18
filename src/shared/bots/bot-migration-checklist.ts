// Owner destination setup checklist builder for migrated bots.

import type {
  BotMigrationSetupChecklist,
  BotMigrationSetupChecklistItem,
  BotMigrationWorkspaceLink
} from './bot-migration'

export type BotSetupChecklistInputs = {
  agent: string
  hasGitHub: boolean
  hasGoogle: boolean
  slackCount: number
  linearCount: number
  discordCount: number
  telegramCount: number
  larkCount: number
  hostMcpServerNames: readonly string[]
  projectId: string | null
  hasProjectOnDestination: boolean
  skillProjectIds: readonly string[]
  missingSkillProjectIds: readonly string[]
  hasProjectSecretGrants: boolean
  hadToolCredentials: boolean
  chatCount: number
  disabledAutomationCount: number
  disabledWithReason: readonly { id: string; name: string; reason: string }[]
  workspacesNeedingRelink: readonly BotMigrationWorkspaceLink[]
}

type ChecklistTranslator = (
  key: string,
  fallback: string,
  options?: Record<string, string | number>
) => string

const defaultChecklistTranslator: ChecklistTranslator = (_key, fallback, options) => {
  if (!options) {
    return fallback
  }
  return fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
}

/** Builds a structured owner setup checklist explaining what moves vs needs destination setup. */
export function buildBotMigrationSetupChecklist(
  input: BotSetupChecklistInputs,
  t: ChecklistTranslator = defaultChecklistTranslator
): BotMigrationSetupChecklist {
  const items: BotMigrationSetupChecklistItem[] = []

  items.push({
    kind: 'agent-sign-in',
    title: t('bots.move.checklist.agentSignInTitle', 'Verify {{agent}} sign-in on destination', {
      agent: input.agent
    }),
    detail: t(
      'bots.move.checklist.agentSignInDetail',
      'Local CLI sessions and credentials for {{agent}} stay on each computer. Confirm you are signed in before resuming chats.',
      { agent: input.agent }
    ),
    required: true
  })

  if (input.hasGitHub) {
    items.push({
      kind: 'github-sign-in',
      title: t('bots.move.checklist.githubTitle', 'Connect GitHub account / gh CLI on destination'),
      detail: t(
        'bots.move.checklist.githubDetail',
        'GitHub OAuth/gh CLI credentials do not transfer across computers.'
      ),
      required: true
    })
  }

  const connectorParts: string[] = []
  if (input.slackCount > 0) {
    connectorParts.push(`Slack (${input.slackCount})`)
  }
  if (input.linearCount > 0) {
    connectorParts.push(`Linear (${input.linearCount})`)
  }
  if (input.discordCount > 0) {
    connectorParts.push(`Discord (${input.discordCount})`)
  }
  if (input.telegramCount > 0) {
    connectorParts.push(`Telegram (${input.telegramCount})`)
  }
  if (input.larkCount > 0) {
    connectorParts.push(`Lark (${input.larkCount})`)
  }
  if (input.hasGoogle) {
    connectorParts.push('Google')
  }
  if (connectorParts.length > 0) {
    items.push({
      kind: 'connector-sign-in',
      title: t('bots.move.checklist.connectorsTitle', 'Verify connectors and Orca sign-in'),
      detail: t(
        'bots.move.checklist.connectorsDetail',
        'Bindings for {{connectors}} moved, but host tokens/webhooks may need destination authorization.',
        { connectors: connectorParts.join(', ') }
      ),
      required: true
    })
  }

  function boundedJoin(values: readonly string[], maxLen = 700): string {
    const parts: string[] = []
    let len = 0
    for (let i = 0; i < values.length; i++) {
      const next = values[i]
      if (parts.length > 0 && len + 2 + next.length > maxLen) {
        parts.push(`+${values.length - i} more`)
        break
      }
      parts.push(next)
      len += (parts.length > 1 ? 2 : 0) + next.length
    }
    return parts.join(', ')
  }

  if (input.hostMcpServerNames.length > 0) {
    items.push({
      kind: 'mcp-servers',
      title: t('bots.move.checklist.mcpTitle', 'Configure host MCP servers'),
      detail: t(
        'bots.move.checklist.mcpDetail',
        'These host MCP servers were attached: {{servers}}. Install or authorize them on the destination.',
        { servers: boundedJoin(input.hostMcpServerNames) }
      ),
      required: true
    })
  }

  if (input.hadToolCredentials || input.hasProjectSecretGrants) {
    items.push({
      kind: 'local-secrets',
      title: t('bots.move.checklist.secretsTitle', 'Re-enter local secrets and tool credentials'),
      detail: t(
        'bots.move.checklist.secretsDetail',
        'Saved API tokens, project secret grants, and .orca tool credentials are never copied across computers.'
      ),
      required: true
    })
  }

  if (input.projectId && !input.hasProjectOnDestination) {
    items.push({
      kind: 'project-binding',
      title: t('bots.move.checklist.missingProjectTitle', 'Relink missing bound project'),
      detail: t(
        'bots.move.checklist.missingProjectDetail',
        'The bound project ({{projectId}}) or skill projects were not found on this computer.',
        { projectId: input.projectId }
      ),
      required: false
    })
  } else if (input.missingSkillProjectIds.length > 0) {
    items.push({
      kind: 'project-binding',
      title: t('bots.move.checklist.missingSkillTitle', 'Relink missing skill projects'),
      detail: t(
        'bots.move.checklist.missingSkillDetail',
        'Missing skill projects on destination: {{projects}}.',
        { projects: boundedJoin(input.missingSkillProjectIds) }
      ),
      required: false
    })
  }

  if (input.workspacesNeedingRelink.length > 0) {
    items.push({
      kind: 'workspaces',
      title: t('bots.move.checklist.workspacesTitle', 'Relink or review workspace references'),
      detail: t(
        'bots.move.checklist.workspacesDetail',
        '{{count}} linked workspace(s) were not auto-matched by repository identity and remain detached.',
        { count: input.workspacesNeedingRelink.length }
      ),
      required: false
    })
  }

  if (input.disabledAutomationCount > 0) {
    items.push({
      kind: 'automations-disabled',
      title: t('bots.move.checklist.automationsTitle', 'Review and re-enable imported automations'),
      detail: t(
        'bots.move.checklist.automationsDetail',
        '{{count}} automation(s) imported disabled without missed-run catch-up.',
        { count: input.disabledAutomationCount }
      ),
      required: false
    })
  }

  if (input.chatCount > 0) {
    items.push({
      kind: 'fresh-chat-sessions',
      title: t('bots.move.checklist.chatsTitle', 'Fresh provider CLI sessions on next reply'),
      detail: t(
        'bots.move.checklist.chatsDetail',
        '{{count}} chat conversation(s) keep their full history; the first reply starts a new CLI session with a bounded context summary.',
        { count: input.chatCount }
      ),
      required: false
    })
  }

  items.push({
    kind: 'running-processes',
    title: t('bots.move.checklist.processesTitle', 'Original paused; processes do not migrate'),
    detail: t(
      'bots.move.checklist.processesDetail',
      'Live processes stayed off the wire and the original computer remains paused until you delete or restore it.'
    ),
    required: false
  })

  return {
    items,
    missingProjectId: input.hasProjectOnDestination ? null : input.projectId,
    missingSkillProjectIds:
      input.missingSkillProjectIds.length > 0 ? [...input.missingSkillProjectIds] : undefined,
    disabledAutomationCount: input.disabledAutomationCount,
    disabledWithReason: [...input.disabledWithReason],
    workspacesNeedingRelink: [...input.workspacesNeedingRelink]
  }
}
