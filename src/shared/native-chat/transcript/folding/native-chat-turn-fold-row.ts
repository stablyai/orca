import type { NativeChatMessage, NativeChatRole } from '../../native-chat-types'

/** Each surface supplies its own row-content results so folding sees exactly the prose it renders. */
export type NativeChatTurnFoldRow = {
  goalCheckAnswer?: boolean
  /** The turn this row belongs to; undefined before the first user message. */
  turnKey: string | undefined
  role: NativeChatRole
  /** Whether the row draws prose — the only thing that can be an answer. */
  rendersProse: boolean
  /** Invisible rows cannot justify a disclosure: they hide nothing. */
  draws: boolean
  /** Spawn/task rows outlive their turn and may be the only outcome report; never fold them. */
  outlivesTurn: boolean
  /** System failures compete as final answers so failed turns end on visible errors. */
  reportsFailure: boolean
  /** Plans and turn notices remain visible independently of the agent's answer. */
  explainsTurn: boolean
  /** A person's steer, a delegated prompt or a Stop hook's send-back interrupts the turn, so the prose before this row is an answer too. */
  endsAnswer: boolean
  /** A person's message inside a turn it did not open; the agent's next reply answers it. */
  steersTurn?: boolean
  /** An advisor card can land mid-run, so it marks only a reply drawn right before it that no work followed. */
  endsWordsReply: boolean
  /** The row puts a question to the person, who answers from the words that led up to it. */
  asks: boolean
  /** How an agent's spoken reply ends; a row draws its tool calls after its words, so `work` means work followed them. */
  replyEnd: 'words' | 'work' | undefined
  replyBoundary?: boolean
  botReply?: NativeChatMessage
  quietMarker?: boolean
  /** A hook failed; it reports on the turn without ending it. */
  failedHook: boolean
}
