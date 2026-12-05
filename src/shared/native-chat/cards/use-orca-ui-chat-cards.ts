// A chat's native cards on desktop and the phone: every surface folded from its replies in order,
// the person's edits saved on the chat's host, a drawn surface's data and clicks, and card files.
import type * as React from 'react'
import type { NativeChatMessage } from '../native-chat-types'
import type { OrcaUiComponent } from './orca-ui-catalog'
import { orcaUiChoiceKey, orcaUiClick } from './orca-ui-action-message'
import {
  orcaUiChatReplies,
  orcaUiChatSurfaces,
  sameOrcaUiChatReplies,
  type OrcaUiChatParseCache,
  type OrcaUiChatReply
} from './orca-ui-chat-surfaces'
import {
  isOrcaUiObject,
  orcaUiGetAt,
  orcaUiPointer,
  orcaUiSetAt,
  type OrcaUiJson,
  type OrcaUiObject
} from './orca-ui-data-model'
import type { OrcaUiScope } from './orca-ui-resolve'
import {
  ORCA_UI_CHOSEN_KEY,
  orcaUiMergeEdits,
  type OrcaUiSavedState,
  type OrcaUiSurface,
  type OrcaUiSurfaces
} from './orca-ui-surface'
import {
  createOrcaUiSavedStatesHook,
  type OrcaUiCardFiles,
  type OrcaUiCardHost
} from './use-orca-ui-card-saved-states'

export type { OrcaUiCardFiles, OrcaUiCardHost }

export type OrcaUiChatCards = {
  surfaces: OrcaUiSurfaces
  /** Saves an edit: the values it wrote, by pointer, on the agent messages it was made on. */
  edit: (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => void
  /** A card file arrived from the host (the block on screen asked for it): rebuild with it. */
  fileArrived: () => void
  /** Surfaces whose edits the host refused as too large: they stay on this screen only. */
  unsaved: ReadonlySet<string>
}

/** What every component in one drawn surface reads: its data, how to write it, how to act. */
export type OrcaUiSurfaceRender<ClickEvent = void> = {
  components: ReadonlyMap<string, OrcaUiComponent>
  data: OrcaUiObject
  /** Missing children are still streaming (placeholders) rather than errors. */
  streaming: boolean
  sending: boolean
  /** The last click couldn't be sent. */
  failed: boolean
  /** The clicked action button on this revision (orcaUiChoiceKey); the card's other actions are spent. */
  chosen: string | null
  /** The host refused this card's edits as too large; they stay on this screen only. */
  unsaved: boolean
  /** Writes an input's value at an absolute data path. */
  write: (segments: readonly string[], value: OrcaUiJson | undefined) => void
  /** A click on a component with an action; null where the card can't send. */
  act:
    | ((component: OrcaUiComponent, scope: OrcaUiScope, label: string, event: ClickEvent) => void)
    | null
}

const NONE: ReadonlyMap<string, OrcaUiSavedState> = new Map()

/** Built with the caller's own React: desktop and the phone bundle each resolve a different copy. */
export function createOrcaUiChatCardHooks({
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
}: Pick<typeof React, 'useCallback' | 'useEffect' | 'useMemo' | 'useRef' | 'useState'>) {
  const useSavedStates = createOrcaUiSavedStatesHook({
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState
  })
  return { useOrcaUiChatCards, useOrcaUiSurfaceRender, useOrcaUiCardFile }

  /** The chat's card replies, as the same array while they don't change (streaming other text). */
  function useCardReplies(messages: readonly NativeChatMessage[]): OrcaUiChatReply[] {
    const last = useRef<OrcaUiChatReply[]>([])
    return useMemo(() => {
      const next = orcaUiChatReplies(messages)
      if (!sameOrcaUiChatReplies(last.current, next)) {
        last.current = next
      }
      return last.current
    }, [messages])
  }

  /** Around a chat's own transcript. `chatKey` names the chat; `host` is null where edits stay here. */
  function useOrcaUiChatCards(
    messages: readonly NativeChatMessage[],
    chatKey: string | null,
    host: OrcaUiCardHost | null
  ): OrcaUiChatCards {
    const replies = useCardReplies(messages)
    const hasCards = replies.length > 0
    // Edits made here, keyed by the reply that made the card: a view reused for another chat
    // (whose cards are other replies) never shows them.
    const [local, setLocal] = useState(NONE)
    const [fileRevision, setFileRevision] = useState(0)
    const cache = useRef<{ key: string | null; parsed: OrcaUiChatParseCache }>({
      key: chatKey,
      parsed: new Map()
    })
    if (cache.current.key !== chatKey) {
      cache.current = { key: chatKey, parsed: new Map() }
    }
    // fileRevision: a file that arrived since makes the fold peek again.
    const files = useMemo(
      () =>
        fileRevision >= 0 && host
          ? (file: string) => host.peekFile(file)
          : (_file: string) => undefined,
      [fileRevision, host]
    )
    const { surfaces, madeIn, lastIn } = useMemo(
      () =>
        hasCards
          ? orcaUiChatSurfaces(replies, NONE, files, cache.current.parsed)
          : {
              surfaces: new Map(),
              madeIn: new Map<string, string>(),
              lastIn: new Map<string, string>()
            },
      [files, hasCards, replies]
    )
    const saved = useSavedStates(hasCards ? host : null, chatKey, surfaces, madeIn, lastIn)
    const merged = useMemo(() => {
      if (local.size === 0) {
        return saved.states
      }
      const next = new Map(saved.states)
      for (const [surfaceId, replyId] of madeIn) {
        const edits = local.get(`${replyId}\u0000${surfaceId}`)
        const revision = surfaces.get(surfaceId)?.revision
        const at = lastIn.get(surfaceId)
        // Only edits on the card's current revision count; a rewound branch's never cover the host's.
        if (edits && edits.base === revision && edits.at === at) {
          const host = next.get(surfaceId)
          next.set(
            surfaceId,
            host && host.base === revision && host.at === at ? orcaUiMergeEdits(host, edits) : edits
          )
        }
      }
      return next
    }, [lastIn, local, madeIn, saved.states, surfaces])
    // With saved edits, fold once more so they land at the agent message they were made on.
    const withEdits = useMemo(
      () =>
        merged.size === 0
          ? surfaces
          : orcaUiChatSurfaces(replies, merged, files, cache.current.parsed).surfaces,
      [files, merged, replies, surfaces]
    )
    const { write, unsaved } = saved
    const edit = useCallback(
      (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => {
        const key = `${madeIn.get(surfaceId) ?? ''}\u0000${surfaceId}`
        // Only this chat's replies' edits stay: a pane reused across chats doesn't pile them up.
        const replies = new Set(madeIn.values())
        const at = lastIn.get(surfaceId) ?? madeIn.get(surfaceId) ?? ''
        setLocal((current) =>
          new Map(
            [...current].filter(([other]) => replies.has(other.slice(0, other.indexOf('\u0000'))))
          ).set(key, orcaUiMergeEdits(current.get(key), { base, at, patches: patch }))
        )
        write(surfaceId, base, patch)
      },
      [lastIn, madeIn, write]
    )
    const fileArrived = useCallback(() => setFileRevision((revision) => revision + 1), [])
    return useMemo(
      () => ({ surfaces: withEdits, edit, fileArrived, unsaved }),
      [edit, fileArrived, unsaved, withEdits]
    )
  }

  /** One drawn surface. Without a chat to save into (a subagent sheet, a group room), edits live on
   *  this copy only; `send` is null where the card can't send. */
  function useOrcaUiSurfaceRender<ClickEvent = void>(
    surface: OrcaUiSurface,
    streaming: boolean,
    cards: OrcaUiChatCards | null,
    send: ((text: string) => Promise<boolean>) | null,
    openUrl: (url: string, event: ClickEvent) => void
  ): OrcaUiSurfaceRender<ClickEvent> {
    const [own, setOwn] = useState<{
      revision: number
      data: OrcaUiObject
      chosen: string | null
    } | null>(null)
    const [sending, setSending] = useState(false)
    const [failed, setFailed] = useState(false)
    const mine = !cards && own?.revision === surface.revision ? own : null
    const data = mine?.data ?? surface.dataModel
    const chosen = cards ? (surface.chosen ?? null) : (mine?.chosen ?? null)
    const unsaved = cards?.unsaved.has(surface.surfaceId) === true
    const latest = useRef({ send, openUrl, cards })
    latest.current = { send, openUrl, cards }
    const canSend = send !== null
    return useMemo<OrcaUiSurfaceRender<ClickEvent>>(
      () => ({
        components: surface.components,
        data,
        streaming,
        sending,
        failed,
        chosen,
        unsaved,
        write: (segments, value) => {
          // Picking what's already picked writes nothing: no rebuild, no save.
          if (JSON.stringify(orcaUiGetAt(data, segments)) === JSON.stringify(value)) {
            return
          }
          if (cards) {
            const pointer = orcaUiPointer(segments)
            cards.edit(surface.surfaceId, surface.revision, { [pointer]: value ?? null })
            return
          }
          const written = orcaUiSetAt(data, segments, value)
          setOwn({
            revision: surface.revision,
            data: isOrcaUiObject(written) ? written : {},
            chosen
          })
        },
        act: canSend
          ? (component, scope, label, event) => {
              const click = orcaUiClick(component, scope, surface.surfaceId, label)
              if (click?.kind === 'open-url') {
                latest.current.openUrl(click.url, event)
              } else if (click && latest.current.send && chosen === null) {
                setSending(true)
                setFailed(false)
                const key = orcaUiChoiceKey(component, scope)
                const revision = surface.revision
                void latest.current.send(click.text).then((sent) => {
                  setSending(false)
                  setFailed(!sent)
                  if (!sent) {
                    return
                  }
                  // The click is kept with the card's edits, so a reload still shows what was chosen.
                  const chat = latest.current.cards
                  if (chat) {
                    chat.edit(surface.surfaceId, revision, { [ORCA_UI_CHOSEN_KEY]: key })
                  } else {
                    setOwn((current) => ({
                      revision,
                      data: current?.revision === revision ? current.data : surface.dataModel,
                      chosen: key
                    }))
                  }
                })
              }
            }
          : null
      }),
      [canSend, cards, chosen, data, failed, sending, streaming, surface, unsaved]
    )
  }

  /** A card file's contents: undefined while it's read, null when it can't be. Read once per file
   *  while shown; what came back stays with the card after the cache drops it. */
  function useOrcaUiCardFile(
    file: string,
    files: OrcaUiCardFiles | null,
    arrived: (() => void) | undefined
  ): string | null | undefined {
    const [read, setRead] = useState<{
      files: OrcaUiCardFiles
      file: string
      html: string | null
    }>()
    const arrivedRef = useRef(arrived)
    arrivedRef.current = arrived
    useEffect(() => {
      if (!files || files.peekFile(file) !== undefined) {
        return
      }
      let live = true
      void files.readFile(file).then((html) => {
        if (live) {
          setRead({ files, file, html })
          if (html !== null) {
            arrivedRef.current?.()
          }
        }
      })
      return () => {
        live = false
      }
    }, [file, files])
    const cached = files?.peekFile(file)
    if (!files || cached !== undefined) {
      return files ? cached : null
    }
    return read?.files === files && read.file === file ? read.html : undefined
  }
}
