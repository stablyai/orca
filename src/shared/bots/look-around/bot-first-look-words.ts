// The one line a new bot's first screen says, in each client's language.
import type { FirstLookArea } from './bot-first-look'
import type { BotSetupStatus } from '../create/bot-setup-status'
import type { BotChatTranslate } from '../chat-tree/bot-chat-tree'

const AREA_TEXT: Record<FirstLookArea, (t: BotChatTranslate) => string> = {
  projects: (t) =>
    t('bots.firstScreen.projectsReading', 'Projects: looking at what you have in Orca…'),
  github: (t) => t('bots.firstScreen.githubReading', 'GitHub: reading your open PRs…'),
  linear: (t) => t('bots.firstScreen.linearReading', 'Linear: reading your open issues…'),
  workspaces: (t) =>
    t('bots.firstScreen.workspacesReading', 'Workspaces: looking at what your agents are doing…'),
  tools: (t) => t('bots.firstScreen.toolsReading', 'Your tools: MCP servers…')
}

/** The one line under a new bot's name. */
export function botSetupLine(
  status: BotSetupStatus,
  area: FirstLookArea | null,
  agent: string,
  t: BotChatTranslate
): string {
  if (status.state === 'failed') {
    return t('bots.firstScreen.failed', 'Couldn’t finish setting up')
  }
  if (status.detail) {
    return status.detail
  }
  if (status.state === 'starting') {
    return t('bots.firstScreen.starting', 'Starting {{agent}}…', { agent })
  }
  return area ? AREA_TEXT[area](t) : t('bots.firstScreen.reading', 'Getting to know your setup…')
}
