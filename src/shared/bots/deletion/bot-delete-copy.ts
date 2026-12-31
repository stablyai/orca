/** What the Delete question says, on the desktop and the phone. */
import { joinSentences } from '#shared/text/sentence-joining'
import type { BotDeletePlan } from './bot-delete-plan'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string
type AgentLabel = (agent: string) => string

function folderSentence(t: Translate, folder: BotDeletePlan['folder']): string {
  switch (folder) {
    case 'trash':
      return t('bots.delete.trash', 'Its folder, with its soul and memory, moves to the Trash.')
    case 'recycle-bin':
      return t(
        'bots.delete.recycleBin',
        'Its folder, with its soul and memory, moves to the Recycle Bin.'
      )
    case 'no-trash':
      return t(
        'bots.delete.noTrash',
        'Its folder, with its soul and memory, stays: that computer has no Trash.'
      )
    case 'in-use':
      return t('bots.delete.inUse', 'Its folder stays: a project or workspace is inside.')
    case 'not-its-own':
      return t('bots.delete.notItsOwn', "Its folder stays: it may not be only this bot's.")
    case 'gone':
      return ''
  }
}

function copiesSentence(t: Translate, plan: BotDeletePlan, agentLabel: AgentLabel): string {
  const agents = plan.agentsKeepingCopies.map(agentLabel)
  return agents.length === 0
    ? ''
    : t(
        'bots.delete.agentCopies',
        '{{agents}} keep their own copies of the chats on that computer.',
        {
          agents: agents.join(', '),
          count: agents.length,
          defaultValue_one: '{{agents}} keeps its own copy of the chats on that computer.'
        }
      )
}

export function botDeleteText(
  t: Translate,
  plan: BotDeletePlan,
  agentLabel: AgentLabel,
  /** The first answer no longer held, so the person is asked again. */
  again = false
): string {
  return joinSentences([
    again
      ? t('bots.delete.changed', 'What deleting it does has changed, so nothing was deleted yet.')
      : '',
    plan.shared
      ? t(
          'bots.delete.chatsShared',
          "All its chats are deleted for good, also those of people it's shared with."
        )
      : t('bots.delete.chats', 'Its chats are deleted for good.'),
    folderSentence(t, plan.folder),
    copiesSentence(t, plan, agentLabel)
  ])
}

/** One text for several bots that all go the same plain way, or null when they need words of their own. */
export function botsDeleteText(
  t: Translate,
  plans: readonly BotDeletePlan[],
  names: string,
  agentLabel: AgentLabel
): string | null {
  const [first] = plans
  const sameWay = JSON.stringify(first)
  if (plans.length < 2 || first.shared || plans.some((plan) => JSON.stringify(plan) !== sameWay)) {
    return null
  }
  const folders =
    first.folder === 'trash'
      ? t(
          'bots.delete.manyTrash',
          '{{names}}. Their chats are deleted for good. Their folders, with their soul and memory, move to the Trash.',
          { names }
        )
      : first.folder === 'recycle-bin'
        ? t(
            'bots.delete.manyRecycleBin',
            '{{names}}. Their chats are deleted for good. Their folders, with their soul and memory, move to the Recycle Bin.',
            { names }
          )
        : null
  return folders && joinSentences([folders, copiesSentence(t, first, agentLabel)])
}
