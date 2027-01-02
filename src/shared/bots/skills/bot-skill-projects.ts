import type { BotAgentSkillsFolder } from '../sharing/bot-package'

/** A linked project's skills as Settings shows them. */
export type BotSkillProjectView = {
  repoId: string
  name: string
  /** local: scanned on this computer; remote: on another host, which a bot can't load yet; missing: no longer a project. */
  status: 'local' | 'remote' | 'missing'
  /** The skills folder the bot loads, by its name alone for a teammate; null when the project has none. */
  skillsDir: string | null
  skills: { name: string; description: string | null }[]
  /** Its skills are unknown, not absent: reading them would start `distro`, or it is offline. */
  unread?: { distro: string; why: 'stopped' | 'unverifiable' | 'offline' | 'offlineDrive' }
}

/** A bot's own skills as Settings shows them: skills/ in its home (every agent loads them), then any
 *  that only one agent's folder holds. */
export type BotOwnSkillsView = {
  /** By its name alone for a teammate. What Open folder shows: skills/, or for an older bot with none there, the agent folder its skills are in. */
  skillsDir: string
  /** `skillsDir` isn't there yet: the bot's first chat makes it. */
  skillsDirMissing?: true
  /** One per real folder (`folder` tells two skills of one name apart), with each agent folder that
   *  loads it: empty when something else holds both of its names, absent (unknown) from an earlier
   *  development build. */
  skills: {
    name: string
    description: string | null
    folder: string
    loadedBy?: BotAgentSkillsFolder[]
  }[]
  /** Skills kept in the agents' own folders, the same way. */
  agentOnly: {
    name: string
    description: string | null
    folder: string
    loadedBy: BotAgentSkillsFolder[]
  }[]
}

/** Agents that skip the linked skill folders Orca loads project skills from, so their bots get a list instead. */
export const BOT_AGENTS_LISTING_LINKED_SKILLS: readonly string[] = [
  'grok',
  'antigravity',
  'cursor',
  'hermes',
  'kimi',
  'kiro',
  'goose',
  'kilo',
  'mimo-code',
  'minimax-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'muse',
  'dsh',
  'qoder-cn',
  'zcode',
  // GJC loads `.gjc` skills, not Orca's linked `.agents/skills` roots.
  'gajae-code'
]
