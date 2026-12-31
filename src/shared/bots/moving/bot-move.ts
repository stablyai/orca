// Moving a bot to another computer: what its record says while it moves, what stands in the way, and
// the progress a window shows. The bot works in one place only: here until the commit, there after.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** On the bot's record while it moves. `leaving`: this computer hands it over; `arriving`: it is
 *  being set up here and does nothing until it is started. */
export const BotMoveSchema = lazyZodSchema(() =>
  z.object({
    id: z.uuid(),
    role: z.enum(['leaving', 'arriving']),
    /** The other computer's name. */
    peer: z.string().max(256),
    at: z.number(),
    /** Its owner had it paused before the move, so it stays paused after it. */
    wasPaused: z.literal(true).optional()
  })
)
export type BotMove = z.infer<typeof BotMoveSchema>

export const BOT_MOVE_PROBLEM_CODES = [
  'unreachable',
  'outdated',
  'bots-off',
  'agent-missing',
  'store-mismatch',
  'already-moving',
  'workers-running',
  'unpushed-workspaces',
  'secrets-in-home',
  'too-large'
] as const
export type BotMoveProblem = {
  code: (typeof BOT_MOVE_PROBLEM_CODES)[number]
  /** Which computer has it. */
  side: 'from' | 'to'
  /** What it names: agent, folders, `file:line`s. */
  names?: string[]
}

/** What does not follow a bot, for its owner to redo on the new computer. */
export const BOT_MOVE_LEFTOVER_CODES = [
  'slack',
  'linear',
  'github',
  'google',
  'discord',
  'teams',
  'telegram',
  'lark',
  'tool-keys',
  'projects',
  'event-automations',
  'computer-automations',
  'workspaces',
  'shares',
  'other-chats'
] as const
export const BotMoveLeftoverSchema = lazyZodSchema(() =>
  z.object({
    code: z.enum(BOT_MOVE_LEFTOVER_CODES),
    names: z.array(z.string()).max(1000).optional()
  })
)
export type BotMoveLeftover = z.infer<typeof BotMoveLeftoverSchema>

export type BotMoveContents = {
  bytes: number
  chats: number
  items: number
  automations: number
}

export type BotMoveCheck = {
  problems: BotMoveProblem[]
  contents: BotMoveContents | null
  leftovers: BotMoveLeftover[]
}

export const BOT_MOVE_STEPS = ['stop', 'pack', 'send', 'install', 'start'] as const
export type BotMoveStep = (typeof BOT_MOVE_STEPS)[number]

/** One move as its windows show it. */
export type BotMoveProgress = {
  id: string
  botId: string
  /** The computers, by environment id; null is this one. */
  from: string | null
  to: string | null
  /** Absent from a host older than the kept copy. */
  fromName?: string
  toName: string
  /** The bot's id on the new computer, once made there. */
  newBotId: string | null
  state: 'moving' | 'interrupted' | 'cancelling' | 'done'
  step: BotMoveStep
  sentBytes: number
  totalBytes: number
  /** Past the point of return: the bot is on the new computer. */
  committed: boolean
  /** When the old computer gave the bot up: what it keeps is as of then. */
  keptAt?: number
  /** The bot returns to a computer it left, in place of what that one kept. */
  back?: true
  /** Why it stopped; the move goes on by itself when `retrying`. */
  error?: { kind: 'connection' | 'refused'; text: string; retrying: boolean }
  leftovers: BotMoveLeftover[]
}
