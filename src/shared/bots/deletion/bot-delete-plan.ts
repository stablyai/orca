/** What deleting a bot does on its computer, read before the person is asked. */

/** `trash`, `recycle-bin`: moved there. `erased`: this host has none. `stays`: not only this bot's folder.
 *  `gone`: moved or deleted by hand earlier. */
export type BotDeleteFolder = {
  path: string
  result: 'trash' | 'recycle-bin' | 'erased' | 'stays' | 'gone'
  /** For `stays`: another Orca on the computer has the bot too, a project or workspace uses the
   *  folder, or it can't be shown to be this bot's. */
  why?: 'other-orca' | 'in-use' | 'not-its-own'
}

export type BotDeletePlan = {
  /** People besides the owner whose chats with the bot go too. */
  people: number
  folder: BotDeleteFolder
  /** Agents whose own copy of these chats Orca can't delete. */
  agentsKeepingCopies: string[]
}

export type BotDeleted = {
  deleted: boolean
  folder?: BotDeleteFolder
  /** Agents that still hold a copy: `agentsKeepingCopies`, or one still open somewhere. */
  copiesLeft?: string[]
}
