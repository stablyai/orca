// The note a bot's chat shows once when it started without the skills of its offline WSL projects.

import type { NativeChatTextBlock } from '../../native-chat-types'

export const BOT_OFFLINE_SKILLS_FRAME_KIND = 'notice:bot-offline-skills'
// ASCII only: the server bundle carries these.
export const BOT_OFFLINE_SKILLS_IN_WSL_COPY =
  "Skills not loaded from offline WSL projects: {{projects}}. To use them, copy their skill folders into {{bot}}'s own skills in its settings."
export const BOT_OFFLINE_SKILLS_ON_DRIVE_COPY =
  'Skills not loaded from offline projects on a Windows drive: {{projects}}. See each project in the sidebar for how to open it, then start a new chat.'

/** Project names; `onDrive`: a Windows drive opened through WSL. */
export type BotOfflineSkillsNotice = { bot: string; inWsl: string[]; onDrive: string[] }

function names(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
    : []
}

export function readBotOfflineSkillsFrame(
  frame: NativeChatTextBlock['providerFrame']
): BotOfflineSkillsNotice | null {
  if (
    frame?.provider !== 'orca' ||
    frame.kind !== BOT_OFFLINE_SKILLS_FRAME_KIND ||
    frame.payload.truncated
  ) {
    return null
  }
  try {
    const value: unknown = JSON.parse(frame.payload.head)
    if (typeof value !== 'object' || value === null) {
      return null
    }
    const bot = 'bot' in value && typeof value.bot === 'string' ? value.bot : ''
    const inWsl = names('inWsl' in value ? value.inWsl : null)
    const onDrive = names('onDrive' in value ? value.onDrive : null)
    return bot && inWsl.length + onDrive.length > 0 ? { bot, inWsl, onDrive } : null
  } catch {
    return null
  }
}

/** One line per kind of project, each worded by `say`. */
export function botOfflineSkillsLines(
  notice: BotOfflineSkillsNotice,
  say: (kind: 'inWsl' | 'onDrive', values: { projects: string; bot: string }) => string
): string {
  return (['inWsl', 'onDrive'] as const)
    .filter((kind) => notice[kind].length > 0)
    .map((kind) => say(kind, { projects: notice[kind].join(', '), bot: notice.bot }))
    .join('\n')
}

/** The text clients that predate the notice print. */
export function botOfflineSkillsText(notice: BotOfflineSkillsNotice): string {
  return botOfflineSkillsLines(notice, (kind, { projects, bot }) =>
    (kind === 'inWsl' ? BOT_OFFLINE_SKILLS_IN_WSL_COPY : BOT_OFFLINE_SKILLS_ON_DRIVE_COPY).replace(
      /\{\{(projects|bot)\}\}/g,
      (_match, name) => (name === 'bot' ? bot : projects)
    )
  )
}
