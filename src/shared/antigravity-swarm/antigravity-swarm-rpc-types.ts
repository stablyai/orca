// RPC response and streaming event types for Antigravity Swarm inspection.

import type {
  SwarmBoardMessage,
  SwarmDelta,
  SwarmMemberStatus,
  SwarmMemberTranscriptEntry,
  SwarmRawFiles,
  SwarmSnapshot
} from './antigravity-swarm-types'

export type AntigravitySwarmReadError = 'session_not_found' | 'unsupported_location' | 'unavailable'

export type AntigravitySwarmReadResult =
  | {
      ok: true
      status: 'none' | 'unchanged' | 'snapshot' | 'delta'
      etag?: string
      rosterKey?: string
      snapshot?: SwarmSnapshot
      delta?: SwarmDelta
      raw?: SwarmRawFiles
    }
  | { ok: false; error: AntigravitySwarmReadError }

export type AntigravitySwarmMessagesResult =
  | {
      ok: true
      stale?: true
      notFound?: true
      rosterKey: string
      offset?: number
      before?: number
      totalMessages?: number
      messages?: SwarmBoardMessage[]
    }
  | { ok: false; error: AntigravitySwarmReadError }

export type AntigravitySwarmMemberTranscriptResult =
  | {
      ok: true
      memberName: string
      conversationId: string
      model?: string
      status: SwarmMemberStatus
      totalSteps: number
      entries: SwarmMemberTranscriptEntry[]
      hasMore: boolean
    }
  | { ok: false; error: AntigravitySwarmReadError | 'member_not_found' }

export type AntigravitySwarmFrameMimeType = 'image/png' | 'image/jpeg' | 'image/webp'

export type AntigravitySwarmReadFrameError =
  | 'not_found'
  | 'forbidden'
  | 'too_large'
  | 'unsupported_location'

export type AntigravitySwarmReadFrameResult =
  | {
      ok: true
      mimeType: AntigravitySwarmFrameMimeType
      base64: string
      byteOffset: number
      totalBytes: number
      complete: boolean
      /** Optional version token for chunked read continuity (dev:ino:size:mtimeMs). */
      etag?: string
    }
  | { ok: false; error: AntigravitySwarmReadFrameError }

export type AntigravitySwarmStreamEvent =
  | { type: 'snapshot'; etag: string; rosterKey: string; snapshot: SwarmSnapshot }
  | { type: 'delta'; etag: string; rosterKey: string; delta: SwarmDelta }
  | { type: 'none' }
  | { type: 'error'; reason: string }
