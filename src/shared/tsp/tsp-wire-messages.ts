// Minimal TSP wire shapes, vendored from oh-my-pi packages/wire/src/tsp.ts (MIT, (c) 2025-2026 Can Bölük, Stencil Labs, Inc.).
import type { TspInteractionEvent, TspSurfaceMode } from './tsp-document-contract'

export const TSP_VERSION = 1
/** APC identifier: every TSP message starts with `tsp;`. */
export const TSP_APC_ID = 'tsp'
/** Largest body a program sends unchunked (advertised as `apc` in the hello reply). */
export const TSP_DEFAULT_APC_LIMIT = 65_536
/** Unacknowledged frames a program may have in flight (advertised as `credits`). */
export const TSP_DEFAULT_CREDITS = 2

/** Program → terminal verbs; `t` is obsolete and ignored. */
export type TspProgramVerb = 'q' | 'o' | 'f' | 'b' | 's' | 'x' | 't'
/** Terminal → program verbs. */
export type TspTerminalVerb = 'r' | 'e'

/** A node as an `add` op carries it. */
export type TspWireNode = {
  readonly id: string
  readonly k: string
  readonly p?: Readonly<Record<string, unknown>>
  readonly c?: readonly TspWireNode[]
}

export type TspScrollBy = 'line-up' | 'line-down' | 'page-up' | 'page-down' | 'start' | 'end'
export type TspRevealWhere = 'start' | 'end' | 'nearest'

export type TspOp =
  | readonly [op: 'add', id: string, parent: string, before: string | null, node: unknown]
  | readonly [op: 'set', id: string, props: Readonly<Record<string, unknown>>]
  | readonly [op: 'text', id: string, mode: 'append' | 'replace', text: string]
  | readonly [op: 'splice', id: string, at: number, del: number, text: string]
  | readonly [op: 'move', id: string, parent: string, before: string | null]
  | readonly [op: 'del', id: string]
  | readonly [op: 'settle', id: string]
  | readonly [op: 'focus', id: string | null]
  | readonly [op: 'reveal', id: string, where: TspRevealWhere]
  | readonly [op: 'scroll', id: string, by: TspScrollBy]
  | readonly [op: 'suspend']
  | readonly [op: 'resume']

/** Verb `f`: ops stay unknown until applied, so a malformed op is rejected with its index. */
export type TspFrame = { readonly sf: string; readonly s: number; readonly ops: readonly unknown[] }

/** Verb `o`. omp also sends `inline:true` for a screen surface drawn in place of the inline one. */
export type TspOpen = {
  readonly id: string
  readonly mode: TspSurfaceMode
  readonly title?: string
  readonly role?: string
  readonly adopt: boolean
  readonly listen: boolean
}

/** Verb `x`; `keep` defaults to true. */
export type TspClose = { readonly id: string; readonly keep: boolean }

export type TspQuery =
  | {
      readonly q: 'hello'
      readonly v: readonly number[]
      readonly app?: string
      readonly ver?: string
      readonly features: readonly string[]
    }
  | { readonly q: 'blobs'; readonly ids: readonly string[] }
  | { readonly q: 'other' }

export type TspCell = { readonly w: number; readonly h: number }

export type TspHelloReply = {
  r: 'hello'
  v: number
  term: string
  ver?: string
  kinds: readonly string[]
  features: readonly string[]
  apc: number
  credits: number
  cols: number
  cell?: TspCell
  dark: boolean
  reduceMotion: boolean
  hour12: boolean
}

export type TspReply = TspHelloReply | { r: 'blobs'; have: readonly string[] }

/** Terminal → program events: the host's own reports plus interaction events stamped with `sf`. */
export type TspEvent =
  | { ev: 'ack'; sf: string; s: number }
  | { ev: 'resize'; sf?: string; cols: number; cell?: TspCell; visible?: boolean }
  | { ev: 'theme'; dark: boolean }
  | { ev: 'motion'; reduce: boolean }
  | { ev: 'visible'; sf?: string; visible: boolean }
  | { ev: 'error'; sf?: string; s?: number; op?: number; msg: string }
  | { ev: 'gone'; sf?: string; ids: readonly string[] }
  | (TspInteractionEvent & { sf: string })
