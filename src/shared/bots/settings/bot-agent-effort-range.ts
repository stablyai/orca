// The effort range for the agents a bot starts: what its owner set, and how one effort is moved into it.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { effortRank } from '../../agent-session/options/view/effort-level-order'

/** The levels Claude and Codex share, weakest first. An agent's own levels past either end (Codex's
 *  minimal, ultra and persistent) are reached by leaving that end without a limit. */
export const BOT_AGENT_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type BotAgentEffortLevel = (typeof BOT_AGENT_EFFORT_LEVELS)[number]

export const BotAgentEffortRangeSchema = lazyZodSchema(() =>
  z
    .object({
      /** Absent: no lower limit. */
      lowest: z.enum(BOT_AGENT_EFFORT_LEVELS).optional(),
      /** Absent: no upper limit. */
      highest: z.enum(BOT_AGENT_EFFORT_LEVELS).optional()
    })
    .refine(
      ({ lowest, highest }) => lowest !== undefined || highest !== undefined,
      'Set a lowest or a highest effort.'
    )
    .refine(
      ({ lowest, highest }) => !lowest || !highest || rankOf(lowest) <= rankOf(highest),
      'The lowest effort cannot be above the highest.'
    )
)
export type BotAgentEffortRange = z.infer<typeof BotAgentEffortRangeSchema>

/** Ultracode is Claude's workflow mode at xhigh, `extra-high` is Cursor's xhigh, and persistent is
 *  Codex's level past ultra. */
function rankOf(level: string): number {
  if (level === 'persistent') {
    return Infinity
  }
  return effortRank(level === 'ultracode' || level === 'extra-high' ? 'xhigh' : level) ?? Number.NaN
}

/** False for a name that is no strength, such as OpenCode's `default`. */
export const effortIsRanked = (level: string): boolean => !Number.isNaN(rankOf(level))

const ends = (range: BotAgentEffortRange) => ({
  low: range.lowest ? rankOf(range.lowest) : -Infinity,
  high: range.highest ? rankOf(range.highest) : Infinity
})

export function effortIsInRange(level: string, range: BotAgentEffortRange): boolean {
  const { low, high } = ends(range)
  return rankOf(level) >= low && rankOf(level) <= high
}

/** `wanted` if the range has it. Otherwise the highest level a model offers inside the range that is
 *  not above `wanted`, so it costs no more than asked, or else the lowest above it. Undefined when
 *  the model offers none inside. */
export function effortWithinRange(
  offered: readonly string[],
  wanted: string,
  range: BotAgentEffortRange
): string | undefined {
  if (offered.includes(wanted) && effortIsInRange(wanted, range)) {
    return wanted
  }
  // Ultracode is a mode to choose, never a level to be moved to.
  const inside = offered
    .filter((level) => level !== 'ultracode' && effortIsInRange(level, range))
    .sort((a, b) => rankOf(a) - rankOf(b))
  const target = rankOf(wanted)
  return inside.findLast((level) => rankOf(level) <= target) ?? inside[0]
}

/** The range in words an agent reads, with CLI level names. */
export function describeEffortRange({ lowest, highest }: BotAgentEffortRange): string {
  if (lowest && highest) {
    return lowest === highest ? `\`${lowest}\`` : `\`${lowest}\` to \`${highest}\``
  }
  return lowest ? `\`${lowest}\` or higher` : `\`${highest}\` or lower`
}
