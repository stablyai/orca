import { parseOrcaSessionAddress } from '../../agent-session/identity/orca-session-address'

export type OrchestrationAgentReference = {
  label: string
  address: string
  hostKey: string
  /** A chat or terminal picked under `@`; absent for an agent, which gets mail. */
  kind?: AgentReferenceKind
  /** A terminal agent's `orca_session_id:` address, so the note can page its transcript. */
  session?: string
  /** The agent's logo on its composer pill; never part of the sent text. */
  agentType?: string
}

export type AgentReferenceKind = 'chat' | 'terminal'

export function isAgentReferenceKind(value: unknown): value is AgentReferenceKind {
  return value === 'chat' || value === 'terminal'
}

export function isPublicOrchestrationAddress(address: string): boolean {
  return (
    /^(?:term_[a-zA-Z0-9_-]+|(?:dispatch|run):[a-zA-Z0-9_-]+)$/.test(address) ||
    parseOrcaSessionAddress(address) !== null
  )
}

export function printableAgentLabel(label: string): string {
  return [...label.replace(/[\r\n\u2028\u2029]/g, ' ')]
    .filter(
      (char) =>
        char.charCodeAt(0) >= 32 && !(char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159)
    )
    .join('')
}

/** A name as a note and its `@name` write it. */
export function framedAgentLabel(label: string): string {
  return printableAgentLabel(label).replace(/[\\"[\]]/g, '\\$&') || 'Agent'
}

// Every printed reference carries this; a draft without it holds no agent reference.
const AGENT_REFERENCE_MARK = ' (Orca agent '

export function mayHoldAgentReferences(text: string): boolean {
  return text.includes(AGENT_REFERENCE_MARK)
}

export function agentReferenceToken(reference: OrchestrationAgentReference): string {
  return `@${reference.label}${AGENT_REFERENCE_MARK}${reference.address})`
}

/** The routing line a sent message ends with, one per mentioned agent, chat or terminal. */
export function agentReferenceNote(
  label: string,
  address: string,
  kind?: AgentReferenceKind,
  session?: string
): string {
  const send = `orca orchestration send --to ${address} --subject '<topic>' --body '<message>'`
  if (kind === 'chat') {
    return `[Orca chat "${label}": ${address} — read it with orca agent read ${address}, and message it with ${send}]`
  }
  if (kind === 'terminal') {
    return `[Orca terminal "${label}": ${address} — read it with orca terminal read --terminal ${address}, ${session ? `page its agent's transcript with orca agent read ${session}, ` : ''}and type into it with orca terminal send --terminal ${address} --text '<text>' --enter]`
  }
  return `[Orca agent "${label}": ${address} — message it with ${send}]`
}

const NOTE_HEAD = /^\[Orca (agent|chat|terminal) "((?:[^"\\]|\\.)*)": (\S+) — /
const NOTE_SESSION = /page its agent's transcript with orca agent read (\S+), /

/** `address` is the note's: it opens the mentioned session. `kind` is null for a crew agent. */
export type SentAgentMention = {
  label: string
  kind: AgentReferenceKind | null
  address: string
  /** A terminal note's agent session address. */
  session?: string
}

/** The mention of a note exactly as agentReferenceNote writes it, with the label as the note frames it. */
function noteMention(note: string): { framed: string; mention: SentAgentMention } | null {
  const head = NOTE_HEAD.exec(note)
  if (!head) {
    return null
  }
  const kind = isAgentReferenceKind(head[1]) ? head[1] : null
  const session = kind === 'terminal' ? NOTE_SESSION.exec(note)?.[1] : undefined
  if (agentReferenceNote(head[2], head[3], kind ?? undefined, session) !== note) {
    return null
  }
  // The note escapes `\ " [ ]` as Markdown does; the shown label has no escapes.
  return {
    framed: head[2],
    mention: {
      label: head[2].replace(/\\(.)/g, '$1'),
      kind,
      address: head[3],
      ...(session ? { session } : {})
    }
  }
}

const WORD_END = /[\p{L}\p{N}_]$/u
const WORD_START = /^[\p{L}\p{N}_]/u

/** Where `token` first stands as a whole mention in `text`: `@Ann` is not the start of `@Annette`. */
export function wholeMentionIndex(text: string, token: string): number {
  let at = text.indexOf(token)
  while (at !== -1 && WORD_END.test(token) && WORD_START.test(text.slice(at + token.length))) {
    at = text.indexOf(token, at + 1)
  }
  return at
}

/** A sent message is its typed text, then one routing note per mentioned agent: after a blank line
 *  and one per line, or, for a goal, on the same line after a space each. Gives the typed text and
 *  the mentions, or null when the text does not end in such notes for mentions in the text. */
export function splitAgentReferenceNotes(
  text: string,
  layout: 'message' | 'goal' = 'message'
): { body: string; mentions: SentAgentMention[] } | null {
  let start = text.length
  let notes: string[] = []
  if (layout === 'goal') {
    // A note frames `[` in its label, so ` [Orca ` starts a note and nothing in it.
    for (;;) {
      const at = text.lastIndexOf(' [Orca ', start - 1)
      if (at === -1 || !noteMention(text.slice(at + 1, start))) {
        break
      }
      notes.unshift(text.slice(at + 1, start))
      start = at
    }
  } else if (text.includes('\n\n')) {
    start = text.lastIndexOf('\n\n')
    notes = text.slice(start + 2).split('\n')
  }
  const body = text.slice(0, start)
  const mentions: SentAgentMention[] = []
  for (const note of notes) {
    const found = noteMention(note)
    if (!found || wholeMentionIndex(body, `@${found.framed}`) === -1) {
      return null
    }
    // The send path numbers labels that would repeat; a chip finds its mention by label.
    if (mentions.some(({ label }) => label === found.mention.label)) {
      return null
    }
    mentions.push(found.mention)
  }
  return mentions.length > 0 ? { body, mentions } : null
}
