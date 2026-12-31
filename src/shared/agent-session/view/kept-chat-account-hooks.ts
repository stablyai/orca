import type * as React from 'react'
import type { KeptChatAccount } from '../../rpc-contract/accounts/account-rpc-results'
import type { RpcSendParams } from '../../rpc-contract/rpc-send-params'
import { waitsForChatAccount } from '../failures/agent-session-failure'
import type {
  AgentJournalRenderItem as Item,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import { agentSessionSendBodyFingerprint } from '../requests/structured-agent-session-send-mutation'
import type { QueuedMessageCard } from './structured-agent-session-queued-cards'

/** The host's start waits up to two minutes for the first message to be taken. */
export const KEPT_SEND_TIMEOUT_MS = 130_000
export const KEPT_START_TIMEOUT_MS = 60_000
const NONE: ReadonlySet<string> = new Set()

type Subject = RpcSendParams<'accounts.keptChat'>
type Answer = { subject: Subject; account: KeptChatAccount | null | undefined }
type KeptSend = Extract<RpcSendParams<'accounts.useAccount'>, { sessionId: string }>
type KeptStart = Extract<RpcSendParams<'accounts.useAccount'>, { paneKey: string }>
type KeptPane = Extract<Subject, { paneKey: string }>
const keyOf = (subject: Subject): string =>
  'paneKey' in subject ? subject.paneKey : subject.messageId

export type KeptChat = {
  /** What the line at the message box says; null draws none. */
  account: KeptChatAccount | null
  sending: boolean
  send: () => void
  /** The messages that line speaks for: they show no error of their own. */
  covered: ReadonlySet<string>
  /** Whether those can be sent by their own Send; `notSent` while they cannot and are all there is. */
  sendable: boolean
  notSent: boolean
}

/** These messages as they are on screen now, for an action that must send exactly them. */
export function shownQueuedMessages(
  messages: readonly AgentSessionQueuedMessage[] | null,
  ids: ReadonlySet<string>,
  sessionId: string
): KeptSend['messages'] {
  return (messages ?? [])
    .filter(({ messageId }) => ids.has(messageId))
    .sort((left, right) => left.position - right.position)
    .map(({ messageId, body }) => ({
      messageId,
      fingerprint: agentSessionSendBodyFingerprint(sessionId, body)
    }))
}

/** A chat or terminal whose own account is gone or signed out, for desktop and phone alike. */
export function createKeptChatAccountHooks({
  useEffect,
  useMemo,
  useRef,
  useState
}: Pick<typeof React, 'useEffect' | 'useMemo' | 'useRef' | 'useState'>) {
  /** `account` is undefined where the host could not answer, and null once it can run again. */
  function useKeptAccountAnswer(
    /** Stable while it asks the same host. */
    ask: (subject: Subject) => Promise<KeptChatAccount | null>,
    /** Stable while it names the same message or pane; null asks nothing. */
    subject: Subject | null,
    /** Changes with the host's accounts, and after each press. */
    asked: string
  ): Answer | null {
    const [answer, setAnswer] = useState<Answer | null>(null)
    useEffect(() => {
      if (!subject) {
        return
      }
      let cancelled = false
      const settle = (account: Answer['account']): void => {
        if (!cancelled) {
          setAnswer({ subject, account })
        }
      }
      void ask(subject).then(settle, () => settle(undefined))
      return () => {
        cancelled = true
      }
    }, [ask, subject, asked])
    return subject && answer && keyOf(answer.subject) === keyOf(subject) ? answer : null
  }

  /** The messages that came back for want of the chat's account; `own` for the one it kept. */
  function useKeptWaiting(
    cards: readonly QueuedMessageCard[],
    keeps: boolean,
    sessionId: string | null
  ) {
    const { waiting, own } = useMemo(() => {
      if (!keeps) {
        return { waiting: NONE, own: NONE }
      }
      const [own, waiting] = [new Set<string>(), new Set<string>()]
      for (const card of cards) {
        const why = card.state === 'returned' && waitsForChatAccount(card.returnedRejection)
        for (const held of why === 'kept' ? [own, waiting] : why ? [waiting] : []) {
          held.add(card.messageId)
        }
      }
      return { own, waiting }
    }, [keeps, cards])
    const [first] = waiting
    const subject = useMemo(
      () => (first === undefined || sessionId === null ? null : { sessionId, messageId: first }),
      [sessionId, first]
    )
    return { waiting, own, subject }
  }

  function useKeptChat(input: {
    held: ReturnType<typeof useKeptWaiting>
    cards: readonly QueuedMessageCard[]
    accounts: string
    ask: (subject: Subject) => Promise<KeptChatAccount | null>
    use: (press: KeptSend) => Promise<unknown>
    shown: (ids: ReadonlySet<string>) => KeptSend['messages']
    onError: (error: unknown) => void
  }): KeptChat {
    const { waiting, own, subject } = input.held
    const [presses, setPresses] = useState(0)
    const answer = useKeptAccountAnswer(input.ask, subject, `${presses}:${input.accounts}`)
    const [pressed, setPressed] = useState<{ sessionId: string; account: KeptChatAccount }>()
    const sending = pressed?.sessionId === subject?.sessionId ? pressed?.account : undefined
    const account = subject ? (sending ?? answer?.account ?? null) : null
    const send = (): void => {
      if (sending || !subject || account?.state !== 'removed') {
        return
      }
      const { sessionId } = subject
      // What the person sees now, read before anything can change it.
      const messages = input.shown(waiting)
      setPressed({ sessionId, account })
      const settle = (): void => {
        setPressed(undefined)
        setPresses((count) => count + 1)
      }
      void input
        .use({ sessionId, accountId: account.accountId, messages })
        .then(settle, (error: unknown) => {
          settle()
          input.onError(error)
        })
    }
    // Without the line a message keeps its error, unless it only waited for the chat's own account.
    const covered = account ? waiting : answer && answer.account === undefined ? NONE : own
    const sendable = answer?.account === null && !sending
    return {
      account,
      sending: sending !== undefined,
      send,
      covered,
      sendable,
      notSent: !sendable && covered.size > 0 && covered.size === input.cards.length
    }
  }

  /** The rows of the failures the message box spoke for, which the transcript leaves out. */
  function useKeptFailureRows(
    /** Stable through streamed text. */
    rows: readonly Item[],
    submissions: readonly AgentJournalSubmission[],
    { account, covered, sendable }: KeptChat
  ): ReadonlySet<string> {
    const replaced = useMemo(() => {
      let next = 0
      return account || sendable
        ? rows.flatMap(({ body, itemId, sequence }) => {
            // Both are in journal order; the row a failed start leaves follows the send it was for.
            while ((submissions[next]?.submittedSequence ?? sequence) < sequence) {
              next += 1
            }
            const sent = submissions[next - 1]
            const card = sent?.keptAsQueuedMessageId ?? sent?.queuedMessageId
            const failed = body.kind === 'status' && waitsForChatAccount(body.failure)
            return failed && card && covered.has(card) ? [itemId] : []
          })
        : []
    }, [covered, rows, submissions, account, sendable])
    // Their messages leave the box once sent; what was already told there does not come back here.
    const [told, setTold] = useState(NONE)
    if (replaced.some((id) => !told.has(id))) {
      setTold(new Set([...told, ...replaced]))
    }
    return told
  }

  /** A terminal's line, and the one start of it: on the account and conversation the line named. */
  function useKeptPane(input: {
    pane: KeptPane | null
    asked: string
    ask: (subject: Subject) => Promise<KeptChatAccount | null>
    use: (press: KeptStart) => Promise<unknown>
    onError: (error: unknown) => void
  }) {
    const { pane } = input
    const [starts, setStarts] = useState(0)
    const [startingPane, setStartingPane] = useState<string>()
    const answer = useKeptAccountAnswer(input.ask, pane, `${starts}:${input.asked}`)
    const answered = answer?.account
    const start = ({ conversationId, accountId }: KeptChatAccount): void => {
      if (!pane || conversationId === undefined) {
        return
      }
      setStartingPane(pane.paneKey)
      const settle = (): void => {
        setStartingPane(undefined)
        setStarts((count) => count + 1)
      }
      void input.use({ ...pane, conversationId, accountId }).then(settle, (error: unknown) => {
        settle()
        input.onError(error)
      })
    }
    const startRef = useRef(start)
    useEffect(() => {
      startRef.current = start
    })
    // The refusal can outlive the view that saw the account signed out.
    const attempted = useRef<KeptChatAccount>(undefined)
    useEffect(() => {
      if (answered?.state === 'signed_out') {
        attempted.current = undefined
      }
      if (answered?.state !== 'signed_in') {
        return
      }
      const prior = attempted.current
      if (
        prior &&
        prior.conversationId === answered.conversationId &&
        prior.accountId === answered.accountId
      ) {
        return
      }
      attempted.current = answered
      startRef.current(answered)
    }, [answered])
    const account = answered && answered.state !== 'signed_in' ? answered : null
    return {
      account,
      answered: answer !== null,
      starting: pane !== null && startingPane === pane.paneKey,
      start: () => account && start(account)
    }
  }

  return { useKeptWaiting, useKeptChat, useKeptFailureRows, useKeptPane }
}
