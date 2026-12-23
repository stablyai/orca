export type VoiceCallDirection = 'outbound' | 'inbound'

export type VoiceCallStatus = 'ringing' | 'active' | 'ended' | 'declined'

export type VoiceCallTargetKind = 'bot' | 'bot-chat' | 'session'

export type VoiceCallTarget = {
  kind: VoiceCallTargetKind
  sessionId?: string
  worktreeId?: string
  botId?: string
  botName?: string
  label: string
}

export type VoiceCallRecord = {
  callId: string
  direction: VoiceCallDirection
  status: VoiceCallStatus
  from: string
  title?: string
  message?: string
  target?: VoiceCallTarget
  createdAt: number
  updatedAt: number
  answeredAt?: number
  endedAt?: number
  endReason?: string
}

export type VoiceCallEvent =
  | { type: 'voiceCallIncoming'; call: VoiceCallRecord }
  | { type: 'voiceCallUpdated'; call: VoiceCallRecord }
  | { type: 'voiceCallEnded'; call: VoiceCallRecord }

export type VoiceCallStartResult = { call: VoiceCallRecord }
export type VoiceCallAnswerResult = { call: VoiceCallRecord | null }
export type VoiceCallEndResult = { call: VoiceCallRecord | null }
export type VoiceCallListResult = { calls: VoiceCallRecord[] }

export type VoiceCallTranscriptEntry = {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  timestamp: number
}

export const VOICE_CALL_EVENT_CHANNEL = 'voiceCall:event'
export const VOICE_CALL_MESSAGE_PREFIX = '[Voice]'
export const VOICE_CALL_MAX_MESSAGE_LENGTH = 2_000
export const VOICE_CALL_MAX_LABEL_LENGTH = 120
export const VOICE_CALL_MAX_RECENT_CALLS = 50

export function isTerminalVoiceCallStatus(status: VoiceCallStatus): boolean {
  return status === 'ended' || status === 'declined'
}

export function createVoiceCallRecord(input: {
  callId: string
  direction: VoiceCallDirection
  from: string
  title?: string
  message?: string
  target?: VoiceCallTarget
  now: number
}): VoiceCallRecord {
  const from = input.from.trim().slice(0, VOICE_CALL_MAX_LABEL_LENGTH) || 'Agent'
  const title = input.title?.trim().slice(0, VOICE_CALL_MAX_LABEL_LENGTH) || undefined
  const message = input.message?.trim().slice(0, VOICE_CALL_MAX_MESSAGE_LENGTH) || undefined
  const status: VoiceCallStatus = input.direction === 'inbound' ? 'ringing' : 'active'
  return {
    callId: input.callId,
    direction: input.direction,
    status,
    from,
    ...(title ? { title } : {}),
    ...(message ? { message } : {}),
    ...(input.target ? { target: input.target } : {}),
    createdAt: input.now,
    updatedAt: input.now,
    ...(status === 'active' ? { answeredAt: input.now } : {})
  }
}

export type VoiceCallTransitionAction =
  | { kind: 'accept' }
  | { kind: 'decline'; reason?: string }
  | { kind: 'end'; reason?: string }

export function transitionVoiceCall(
  record: VoiceCallRecord,
  action: VoiceCallTransitionAction,
  now: number
): VoiceCallRecord | null {
  if (isTerminalVoiceCallStatus(record.status)) {
    return null
  }
  if (action.kind === 'accept') {
    if (record.status !== 'ringing') {
      return null
    }
    return {
      ...record,
      status: 'active',
      answeredAt: now,
      updatedAt: now
    }
  }
  if (action.kind === 'decline') {
    if (record.status !== 'ringing') {
      return null
    }
    const endReason = action.reason?.trim().slice(0, VOICE_CALL_MAX_LABEL_LENGTH) || 'declined'
    return {
      ...record,
      status: 'declined',
      endReason,
      endedAt: now,
      updatedAt: now
    }
  }
  const endReason = action.reason?.trim().slice(0, VOICE_CALL_MAX_LABEL_LENGTH) || 'hangup'
  return {
    ...record,
    status: 'ended',
    endReason,
    endedAt: now,
    updatedAt: now
  }
}

/** Formats a spoken utterance for persistence inside a normal chat thread. */
export function formatVoiceTurnMessage(text: string, includeMarker = true): string {
  const trimmed = text.trim()
  if (!trimmed) {
    return ''
  }
  return includeMarker ? `${VOICE_CALL_MESSAGE_PREFIX} ${trimmed}` : trimmed
}

/** Formats elapsed call duration as MM:SS (or HH:MM:SS past an hour). */
export function formatVoiceCallDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

const VOICE_CALL_EVENT_TYPES = new Set<string>([
  'voiceCallIncoming',
  'voiceCallUpdated',
  'voiceCallEnded'
])

/** Wire guard for IPC events from main, so malformed payloads never reach renderer state. */
export function isVoiceCallEvent(value: unknown): value is VoiceCallEvent {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as { type?: unknown; call?: unknown }
  if (typeof candidate.type !== 'string' || !VOICE_CALL_EVENT_TYPES.has(candidate.type)) {
    return false
  }
  if (typeof candidate.call !== 'object' || candidate.call === null) {
    return false
  }
  const call = candidate.call as Partial<VoiceCallRecord>
  return (
    typeof call.callId === 'string' &&
    (call.direction === 'inbound' || call.direction === 'outbound') &&
    typeof call.status === 'string' &&
    typeof call.from === 'string' &&
    typeof call.createdAt === 'number'
  )
}
