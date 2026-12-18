// Host-side view of Tern Surface Protocol (TSP) surfaces, shared by the session that applies frames and the renderer that draws them.
// Protocol: https://docs.stencil.so/tern/protocol/ ; wire mirror: oh-my-pi packages/wire/src/tsp.ts (MIT).

/** Props arrive from an untrusted program: read them through `tsp-prop-readers`, never cast. */
export type TspPropBag = Readonly<Record<string, unknown>>

/** One node of a surface document. Replaced by a new object whenever its props, text or child list change. */
export type TspDocNode = {
  readonly id: string
  readonly kind: string
  readonly props: TspPropBag
  readonly children: readonly string[]
  readonly parent: string | null
  readonly settled: boolean
  /** Host clock (ms) when the node was added or last `set`. */
  readonly receivedAt: number
  /** Host clock (ms) when each age-carrying prop (`age`, or `stats`/`tool`/`retry` holding one) was last written; its age counts back from it. */
  readonly ageOrigins: Readonly<Record<string, number>>
}

export type TspSurfaceMode = 'inline' | 'screen' | 'flow'

export type TspSurfaceSnapshot = {
  readonly id: string
  readonly mode: TspSurfaceMode
  readonly title?: string
  readonly role?: string
  /** Closed with keep: still drawn read-only, receives no events. */
  readonly closed: boolean
  readonly suspended: boolean
}

/** One-shot view requests carried by `reveal` and `scroll` ops. */
export type TspViewCommand =
  | { readonly type: 'reveal'; readonly id: string; readonly where: 'start' | 'end' | 'nearest' }
  | {
      readonly type: 'scroll'
      readonly id: string
      readonly by: 'line-up' | 'line-down' | 'page-up' | 'page-down' | 'start' | 'end'
    }

/** The root node (id = surface id) is implicit; programs add these regions as its children. */
export type TspRegion = 'main' | 'dock' | 'layer'

export type TspDocumentView = {
  readonly surfaceId: string
  getNode(id: string): TspDocNode | undefined
  /** Fires when that node object is replaced or removed. */
  subscribeNode(id: string, listener: () => void): () => void
  /** Id of the root's child playing `region`, if the program created it. */
  getRegionId(region: TspRegion): string | undefined
  getFocusId(): string | null
  subscribeFocus(listener: () => void): () => void
  subscribeCommands(listener: (command: TspViewCommand) => void): () => void
}

export type TspBlob = { readonly mime: string; readonly bytes: Uint8Array }

/** Terminal → program interaction events; the session fills `sf` from the surface that drew the node. */
export type TspInteractionEvent =
  | { ev: 'toggle'; id: string; collapsed: boolean; key?: string }
  | { ev: 'toggle'; id: string; open: boolean; item?: string }
  | { ev: 'select'; id: string; item: string }
  | { ev: 'activate'; id: string; item: string }
  | { ev: 'range'; id: string; from: number; to: number }
  | {
      ev: 'action'
      id: string
      act: string
      value?: string
      item?: string
      mods?: readonly ('shift' | 'ctrl' | 'alt' | 'meta')[]
      checked?: boolean
    }
  | {
      ev: 'change'
      id: string
      item: string
      value: boolean | number | string | readonly string[] | null
    }
  | { ev: 'focus'; id: string }
  | { ev: 'send'; id: string; text: string }
  /** A `doc`'s full new source, ~300 ms after typing pauses and when editing ends. */
  | { ev: 'change'; id: string; text: string }
  /** A new comment on `quote` (`at`: its UTF-16 offset in the source the user saw). */
  | { ev: 'comment'; id: string; quote: string; at: number; note: string }
  /** The edited note of existing comment `comment`. */
  | { ev: 'comment'; id: string; comment: string; note: string }
  | { ev: 'uncomment'; id: string; comment: string }
  /** In-place editing of a `doc` started (`on`) or ended. */
  | { ev: 'editing'; id: string; on: boolean }

export type TspHostSessionView = {
  /** Surfaces to draw, bottom to top (a screen surface covers an inline one). */
  getSurfaces(): readonly TspSurfaceSnapshot[]
  subscribeSurfaces(listener: () => void): () => void
  getDocument(surfaceId: string): TspDocumentView | undefined
  getBlob(id: string): TspBlob | undefined
  subscribeBlobs(listener: () => void): () => void
  /** No-op for closed surfaces and after the program stops listening. */
  dispatch(surfaceId: string, event: TspInteractionEvent): void
}
