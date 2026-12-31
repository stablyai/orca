/** What the Delete question says, on the desktop and the phone. */
import type { BotDeletePlan } from './bot-delete-plan'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

function chatsSentence(t: Translate, people: number): string {
  return people === 0
    ? t('bots.delete.chats', 'Its chats are deleted.')
    : t(
        'bots.delete.chatsShared',
        "Its chats, and those of the {{count}} people it's shared with, are deleted.",
        {
          count: people,
          defaultValue_one:
            "Its chats, and those of the {{count}} person it's shared with, are deleted."
        }
      )
}

function folderSentence(t: Translate, { path, result, why }: BotDeletePlan['folder']): string {
  switch (result) {
    case 'trash':
      return t('bots.delete.trash', 'Its folder, with its soul and memory, moves to the Trash.')
    case 'recycle-bin':
      return t(
        'bots.delete.recycleBin',
        'Its folder, with its soul and memory, moves to the Recycle Bin.'
      )
    case 'erased':
      return t('bots.delete.erased', 'Its folder, with its soul and memory, is deleted for good.')
    case 'gone':
      return ''
    case 'stays':
      if (why === 'in-use') {
        return t('bots.delete.staysInUse', 'Its folder stays: a project or workspace uses it.')
      }
      return why === 'other-orca'
        ? t(
            'bots.delete.staysOtherOrca',
            'Its folder stays: another Orca on that computer has this bot too.'
          )
        : t('bots.delete.stays', "Its folder stays: {{path}} may not be only this bot's.", { path })
  }
}

export function botDeleteCopyKept(t: Translate, agents: string): string {
  return t('bots.delete.agentCopy', 'Copies kept by {{agents}} stay.', { agents })
}

export function botDeleteSentences(
  t: Translate,
  plan: BotDeletePlan,
  agentLabel: (agent: string) => string
): string {
  const agents = plan.agentsKeepingCopies.map(agentLabel).join(', ')
  return [
    chatsSentence(t, plan.people),
    folderSentence(t, plan.folder),
    agents && botDeleteCopyKept(t, agents)
  ]
    .filter(Boolean)
    .join(' ')
}

/** One text for bots that all go the same plain way, or null when some need words of their own. */
export function botsDeleteSentence(
  t: Translate,
  plans: readonly BotDeletePlan[],
  names: string
): string | null {
  const [first] = plans
  const alike = plans.every(
    ({ people, folder, agentsKeepingCopies }) =>
      people === 0 && agentsKeepingCopies.length === 0 && folder.result === first.folder.result
  )
  if (!alike) {
    return null
  }
  switch (first.folder.result) {
    case 'trash':
      return t(
        'bots.delete.manyTrash',
        '{{names}}. Their chats are deleted. Their folders, with their soul and memory, move to the Trash.',
        { names }
      )
    case 'recycle-bin':
      return t(
        'bots.delete.manyRecycleBin',
        '{{names}}. Their chats are deleted. Their folders, with their soul and memory, move to the Recycle Bin.',
        { names }
      )
    case 'erased':
      return t(
        'bots.delete.manyErased',
        '{{names}}. Their chats and folders, with their soul and memory, are deleted for good.',
        { names }
      )
    case 'gone':
    case 'stays':
      return null
  }
}
