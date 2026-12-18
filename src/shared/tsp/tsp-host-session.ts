// The terminal side of TSP for one pane: answers queries, holds surfaces and blobs, writes acks and events back.
import {
  decodeTspBase64,
  encodeTspToProgram,
  parseXtermTspApc,
  TSP_MAX_APC_BYTES,
  TspChunkAssembler,
  utf8ByteLength,
  type TspRawMessage,
  type TspReplyEncoding
} from './tsp-apc-codec'
import { TSP_MAX_BLOB_BYTES, TspBlobStore } from './tsp-blob-store'
import type {
  TspBlob,
  TspDocumentView,
  TspHostSessionView,
  TspInteractionEvent,
  TspSurfaceSnapshot
} from './tsp-document-contract'
import { TspSurfaceStack } from './tsp-surface-stack'
import { decodeTspClose, decodeTspFrame, decodeTspOpen, decodeTspQuery } from './tsp-wire-decoding'
import {
  TSP_DEFAULT_APC_LIMIT,
  TSP_DEFAULT_CREDITS,
  TSP_VERSION,
  type TspCell,
  type TspEvent,
  type TspOpen,
  type TspReply
} from './tsp-wire-messages'

export type TspHelloContext = {
  cols: number
  cell?: TspCell
  dark: boolean
  reduceMotion: boolean
  hour12: boolean
}

export type TspHostSessionOptions = {
  /** Writes to the program's PTY input. */
  write(data: string): void
  /** Node kinds this host draws (hello `kinds`). */
  kinds: readonly string[]
  /** Terminal features (hello `features`). */
  features: readonly string[]
  term: { name: string; version?: string }
  getHelloContext(): TspHelloContext
  /** Checked on each decoded `hello`; false resets the session (dropping a predecessor's surfaces) and leaves the new program unanswered. */
  admitProgram?(): boolean
  replyEncoding: TspReplyEncoding
  now?: () => number
}

/** What the program announced in its last `hello`. */
export type TspProgramInfo = {
  readonly app?: string
  readonly version?: string
  readonly features: readonly string[]
}

export class TspHostSession implements TspHostSessionView {
  readonly #options: TspHostSessionOptions
  readonly #now: () => number
  readonly #chunks = new TspChunkAssembler()
  readonly #blobs = new TspBlobStore()
  readonly #surfaces = new TspSurfaceStack((id) => this.#event({ ev: 'gone', sf: id, ids: [id] }))
  readonly #blobListeners = new Set<() => void>()
  readonly #programListeners = new Set<() => void>()
  #program: TspProgramInfo | null = null
  /** Writes are suppressed after a reset or a `listen:false` `o` until the next `q` or listening `o`. */
  #active = false
  #disposed = false

  constructor(options: TspHostSessionOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  /** xterm APC handler body (`final: 't'`); false lets non-TSP APCs fall through. */
  handleApc(data: string): boolean {
    const raw = parseXtermTspApc(data)
    if (!raw) {
      return false
    }
    if (this.#disposed) {
      return true
    }
    if (data.length * 3 > TSP_MAX_APC_BYTES && utf8ByteLength(data) + 1 > TSP_MAX_APC_BYTES) {
      return true
    }
    const { message, errors } = this.#chunks.feed(raw)
    for (const msg of errors) {
      this.#event({ ev: 'error', msg })
    }
    if (message) {
      this.#receive(message)
    }
    return true
  }

  hasLiveSurface(): boolean {
    return this.#surfaces.hasLive()
  }

  isListening(): boolean {
    return this.#active && this.#surfaces.hasListening()
  }

  getProgram(): TspProgramInfo | null {
    return this.#program
  }

  /** Fires when a `hello` sets the program or a reset forgets it. */
  subscribeProgram(listener: () => void): () => void {
    this.#programListeners.add(listener)
    return () => this.#programListeners.delete(listener)
  }

  reportResize(cols: number, cell?: TspCell, visible?: boolean): void {
    this.#report({
      ev: 'resize',
      sf: this.#surfaces.topLiveId(),
      cols,
      ...(cell ? { cell } : {}),
      ...(visible === undefined ? {} : { visible })
    })
  }

  reportTheme(dark: boolean): void {
    this.#report({ ev: 'theme', dark })
  }

  reportMotion(reduce: boolean): void {
    this.#report({ ev: 'motion', reduce })
  }

  reportVisible(visible: boolean): void {
    this.#report({ ev: 'visible', sf: this.#surfaces.topLiveId(), visible })
  }

  /** An error without `sf` makes the program describe every surface again (bytes were lost). */
  requestResync(msg: string): void {
    this.#report({ ev: 'error', msg })
  }

  /** RIS, the next shell prompt or program exit: forget the hello and every surface. */
  reset(): void {
    this.#active = false
    this.#chunks.clear()
    this.#surfaces.clear()
    if (this.#program) {
      this.#setProgram(null)
    }
  }

  dispose(): void {
    this.reset()
    this.#disposed = true
    this.#surfaces.dispose()
    this.#blobListeners.clear()
    this.#programListeners.clear()
  }

  getSurfaces(): readonly TspSurfaceSnapshot[] {
    return this.#surfaces.snapshots
  }

  subscribeSurfaces(listener: () => void): () => void {
    return this.#surfaces.subscribe(listener)
  }

  getDocument(surfaceId: string): TspDocumentView | undefined {
    return this.#surfaces.find(surfaceId)?.document
  }

  getBlob(id: string): TspBlob | undefined {
    return this.#blobs.get(id)
  }

  subscribeBlobs(listener: () => void): () => void {
    this.#blobListeners.add(listener)
    return () => this.#blobListeners.delete(listener)
  }

  dispatch(surfaceId: string, event: TspInteractionEvent): void {
    const entry = this.#surfaces.find(surfaceId)
    if (!entry || entry.snapshot.closed || !entry.listen) {
      return
    }
    if (event.ev === 'send' && !this.#program?.features.includes('send')) {
      return
    }
    this.#event({ ...event, sf: surfaceId })
  }

  #receive(message: TspRawMessage): void {
    switch (message.verb) {
      case 'q':
        this.#query(message.body)
        return
      case 'o': {
        const open = decodeTspOpen(message.body)
        if (open.ok) {
          this.#active = open.value.listen
          this.#open(open.value)
        } else {
          this.#active = true
          this.#event({ ev: 'error', msg: open.error })
        }
        return
      }
      case 'f':
        this.#frame(message.body)
        return
      case 'x':
        this.#close(message.body)
        return
      case 'b':
        this.#blob(message)
        break
      // `s` needs the `styles` feature, `t` is obsolete, unknown verbs are ignored.
    }
  }

  #query(body: string): void {
    const query = decodeTspQuery(body)
    if (!query) {
      return
    }
    this.#active = true
    if (query.q === 'hello') {
      if (!query.v.includes(TSP_VERSION)) {
        return
      }
      if (this.#options.admitProgram?.() === false) {
        return this.reset()
      }
      this.#setProgram({ app: query.app, version: query.ver, features: query.features })
      const { term, kinds, features } = this.#options
      const context = this.#options.getHelloContext()
      this.#reply({
        r: 'hello',
        v: TSP_VERSION,
        term: term.name,
        ...(term.version === undefined ? {} : { ver: term.version }),
        kinds,
        features,
        apc: TSP_DEFAULT_APC_LIMIT,
        credits: TSP_DEFAULT_CREDITS,
        cols: context.cols,
        ...(context.cell ? { cell: context.cell } : {}),
        dark: context.dark,
        reduceMotion: context.reduceMotion,
        hour12: context.hour12
      })
    } else if (query.q === 'blobs') {
      this.#reply({ r: 'blobs', have: query.ids.filter((id) => this.#blobs.touch(id)) })
    }
  }

  #open(open: TspOpen): void {
    if (!open.adopt) {
      this.#surfaces.open(open, this.#now())
    } else if (!this.#surfaces.adopt(open)) {
      this.#event({ ev: 'gone', ids: [open.id] })
    }
  }

  #frame(body: string): void {
    const decoded = decodeTspFrame(body)
    if (!decoded.ok) {
      if (decoded.sf === undefined || this.#surfaces.find(decoded.sf)?.listen !== false) {
        this.#event({ ev: 'error', msg: decoded.error })
      }
      return
    }
    const { sf, s, ops } = decoded.value
    const entry = this.#surfaces.find(sf)
    if (!entry || entry.snapshot.closed) {
      this.#event({ ev: 'error', sf, msg: `unknown surface ${sf}` })
      return
    }
    const result = entry.document.applyFrame(ops, this.#now())
    this.#surfaces.syncSuspended(entry)
    // A `listen:false` surface hears nothing back, even while another surface listens.
    if (!entry.listen) {
      return
    }
    if (!result.ok) {
      this.#event({ ev: 'error', sf, s, op: result.op, msg: result.error })
    }
    this.#event({ ev: 'ack', sf, s })
    if (!result.ok) {
      // The rolled-back frame left the program's model ahead of ours: have it describe the surface again.
      this.#event({ ev: 'error', msg: `frame ${s} of ${sf} rejected` })
    }
  }

  #close(body: string): void {
    const close = decodeTspClose(body)
    if (!close.ok) {
      this.#event({ ev: 'error', msg: close.error })
      return
    }
    this.#surfaces.close(close.value.id, close.value.keep)
  }

  #blob(message: TspRawMessage): void {
    const bytes = decodeTspBase64(message.body)
    if (!bytes) {
      this.#event({ ev: 'error', msg: 'malformed b body: invalid base64' })
      return
    }
    if (bytes.byteLength > TSP_MAX_BLOB_BYTES) {
      this.#event({ ev: 'error', msg: `blob over ${TSP_MAX_BLOB_BYTES} bytes` })
      return
    }
    this.#blobs.put(message.params.mime ?? 'application/octet-stream', bytes)
    this.#blobListeners.forEach((listener) => listener())
  }

  /** Terminal-originated reports go out only while a listening surface is open. */
  #report(event: TspEvent): void {
    if (this.isListening()) {
      this.#event(event)
    }
  }

  #setProgram(program: TspProgramInfo | null): void {
    this.#program = program
    this.#programListeners.forEach((listener) => listener())
  }

  #event(event: TspEvent): void {
    if (this.#active && !this.#disposed) {
      this.#options.write(encodeTspToProgram('e', event, this.#options.replyEncoding))
    }
  }

  #reply(reply: TspReply): void {
    if (!this.#disposed) {
      this.#options.write(encodeTspToProgram('r', reply, this.#options.replyEncoding))
    }
  }
}
