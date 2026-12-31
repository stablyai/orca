// What a MEMORY.md line says it is, by its first word after the date ("Rule:", "Prefers:", …), and
// whether an untyped line still reads like a standing instruction from the owner.
import { stripBotMemoryDate } from './bot-memory-lines'

const BOT_MEMORY_KINDS = ['rule', 'preference', 'decision', 'lesson', 'fact'] as const
type BotMemoryKind = (typeof BOT_MEMORY_KINDS)[number]

const BOT_MEMORY_KIND_WORDS: Record<BotMemoryKind, string> = {
  rule: 'Rule',
  preference: 'Prefers',
  decision: 'Decided',
  lesson: 'Lesson',
  fact: 'Fact'
}

const KIND_OF_WORD = new Map<string, BotMemoryKind>(
  BOT_MEMORY_KINDS.map((kind) => [BOT_MEMORY_KIND_WORDS[kind].toLowerCase(), kind])
)

const KIND_PREFIX =
  /^(rule|prefers|decided|lesson|fact)(?:\s*[(\uFF08]([^()\uFF08\uFF09]{1,40})[)\uFF09])?\s*[:\uFF1A]\s*/i

/** A fact's kind and project scope from its leading word; null kind: an untyped (legacy) line. */
export function botMemoryLineKind(text: string): {
  kind: BotMemoryKind | null
  scope: string | null
} {
  const typed = KIND_PREFIX.exec(text.trim())
  return typed
    ? { kind: KIND_OF_WORD.get(typed[1].toLowerCase()) ?? null, scope: typed[2]?.trim() || null }
    : { kind: null, scope: null }
}

/** Kinds only the owner's own words may change or retire. */
function isOwnerKind(kind: BotMemoryKind | null): boolean {
  return kind === 'rule' || kind === 'preference' || kind === 'decision'
}

const STANDING_WORDS =
  /\b(always|never|from now on|don['\u2019]?t|do not|stop|must|only|instead of|use \S+ instead)\b/i

/** Words that make an instruction standing rather than one-off. */
function hasStandingWords(text: string): boolean {
  return STANDING_WORDS.test(text)
}

const OWNER_RULE_MARKS =
  /\bowner rule\b|\bfrom now on\b|\bgoing forward\b|\bfor all future\b|\binstead of\b|\buse\b[^.;]*\binstead\b|\bowner (?:said|says|wants|prefers|decided)\b/i

// "Never merge … while CI is red", also after a clause break ("PR #4417 pending: never merge",
// "…, please **don't** merge", "_never_ force push"): a standing word that starts a clause, with
// any Markdown or "please" around it, is shaped as a rule; one inside a clause ("CI never went
// green") is not. "only" counts too: keeping a descriptive "only N are red" in MEMORY.md is the
// safe side of the line.
const RULE_OPENING =
  /(?:^|[:;.!?,(\uFF1A\uFF1B\u3002\uFF0E\uFF01\uFF1F\uFF0C\u3001\uFF08\u2013\u2014|\uFF5C]\s*|\s-\s+)[*_]{0,2}(?:please[*_]{0,2}\s+[*_]{0,2})?(?:always|never|don['\u2019]?t|do not|must|only|stop|from now on)(?![a-z0-9])/i

/** A line a status cleanup must never move: typed as the owner's, marked as an owner rule, or
 *  opening with a standing word. */
export function isOwnerRuleLine(text: string): boolean {
  const body = stripBotMemoryDate(text)
  return (
    isOwnerKind(botMemoryLineKind(body).kind) ||
    OWNER_RULE_MARKS.test(text) ||
    RULE_OPENING.test(body)
  )
}

/** A line consolidation may only change with the owner's words: the owner's kinds, or an untyped
 *  line that reads like a standing instruction until it is typed. */
export function isProtectedBotMemoryLine(text: string): boolean {
  const { kind } = botMemoryLineKind(text)
  return isOwnerRuleLine(text) || (kind === null && hasStandingWords(text))
}
