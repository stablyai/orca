import { SSH_TERMINAL_OUTPUT } from './backend-ssh-ipc-channels'
import { BACKEND_EMULATOR_INVOKES, BACKEND_EMULATOR_PUSHES } from './backend-emulator-ipc-channels'
// Direct: small reads, status, streams. Changes and large content: main.
import type { RuntimeRpcFailure } from '../remote-runtime/rpc/runtime-rpc-envelope'
import { backendRoleMessages } from './backend-service-constants'
import type {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_FILESYSTEM_HOST_SEND_CHANNELS
} from './backend-filesystem-ipc-channels'
import type {
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS
} from './backend-native-chat-ipc-channels'

export const BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD = 'runtime-control.notify'
export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export const BACKEND_RUNTIME_CALL_METHOD = 'runtime-call.dispatch'
export const BACKEND_RUNTIME_SUBSCRIBE_METHOD = 'runtime-subscribe.start'

export function backendRuntimeUnavailableResponse(
  id: string,
  message: string,
  code: string = BACKEND_RUNTIME_UNAVAILABLE_CODE
): RuntimeRpcFailure {
  return {
    id,
    ok: false,
    error: { code, message },
    _meta: { runtimeId: null }
  }
}

export const SPEECH_IPC_CHANNELS = [
  'speech:cleanUpDictation',
  'speech:cancelDictationCleanup',
  'speech:getCatalog',
  'speech:getModelStates',
  'speech:getOpenAiApiKeyStatus',
  'speech:saveOpenAiApiKey',
  'speech:clearOpenAiApiKey',
  'speech:getOpenAiCompatibleProvider',
  'speech:saveOpenAiCompatibleProvider',
  'speech:clearOpenAiCompatibleProvider',
  'speech:downloadModel',
  'speech:cancelDownload',
  'speech:deleteModel',
  'speech:getReadAloudVoices',
  'speech:readAloud',
  'speech:stopReadAloud',
  'speech:startDictation',
  'speech:feedAudio',
  'speech:stopDictation',
  'speech:cancelDictation'
] as const

export const SPEECH_REPLAY_CHANNELS = ['speech:replaceAudio', 'speech:audioBehind'] as const

export const SPEECH_PUSH_CHANNELS = [
  'speech:replay',
  'speech:coverage',
  'speech:ready',
  'speech:partial',
  'speech:final',
  'speech:pending',
  'speech:stopped',
  'speech:error',
  'speech:downloadProgress',
  'speech:readAloudAudio'
] as const

const invokes = new Set<string>([
  'speech:replaceAudio',
  'speech:startDictation',
  'speech:stopDictation',
  'speech:cancelDictation',
  // On the port its samples use, so the reply can't overtake the last of them.
  'speech:readAloud',
  ...BACKEND_EMULATOR_INVOKES,
  'git:status',
  'git:cancelStatus',
  'git:submoduleStatus',
  'git:checkIgnored',
  'git:findHugeFoldersToIgnore',
  'git:conflictOperation',
  'git:refs',
  'git:history',
  'git:atRiskLocalFiles',
  'git:cancelAtRiskLocalFiles',
  'git:rebaseAutoStash',
  'git:branchCompare',
  'git:commitCompare',
  'git:upstreamStatus',
  'git:remoteFileUrl',
  'git:remoteCommitUrl',
  'git:setStatusUpstreamRefWatch',
  'fs:readDir',
  'fs:listMarkdownDocuments',
  'fs:stat',
  'fs:canWatchLinkedFolder',
  'fs:findSymlinkBelowRoot',
  'fs:resolveSymlinkedFiles',
  'fs:pathsExist',
  'fs:pathExists',
  'fs:listFiles',
  'fs:cancelListFiles',
  'fs:readLocalLogTail',
  'fs:startLocalLogTail',
  'fs:stopLocalLogTail',
  'nativeChat:readSession',
  'nativeChat:resolveGrokTranscriptPath',
  'nativeChat:conversationNameFailureOutput'
] satisfies (
  | (typeof SPEECH_IPC_CHANNELS)[number]
  | (typeof SPEECH_REPLAY_CHANNELS)[number]
  | (typeof BACKEND_EMULATOR_INVOKES)[number]
  | (typeof BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number]
  | (typeof BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS)[number]
)[])

// Keep file and folder watches with their replies on main so a port change cannot reorder deletions.
const pushes = new Set<string>([
  ...SPEECH_PUSH_CHANNELS,
  ...BACKEND_EMULATOR_PUSHES,
  ...SSH_TERMINAL_OUTPUT,
  'fs:localLogTailChanged',
  'nativeChat:appended'
] satisfies (
  | (typeof BACKEND_EMULATOR_PUSHES)[number]
  | (typeof SSH_TERMINAL_OUTPUT)[number]
  | (typeof SPEECH_PUSH_CHANNELS)[number]
  | (typeof BACKEND_FILESYSTEM_HOST_SEND_CHANNELS)[number]
  | (typeof BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS)[number]
)[])

export function isDocumentInvokeChannel(channel: unknown): boolean {
  return typeof channel === 'string' && invokes.has(channel)
}

export function isDocumentNotifyChannel(channel: unknown): boolean {
  return channel === 'nativeChat:subscribe' || channel === 'nativeChat:unsubscribe'
}

export function isDocumentPushChannel(channel: string): boolean {
  return pushes.has(channel)
}

const unavailableMessages = new Set([
  ...Object.values(backendRoleMessages('runtime')),
  'Orca disconnected. Try again after it reconnects.'
])

// Electron keeps only the text of an error, so the whole sentence is what identifies it.
const IPC_INVOKE_WRAPPER = /^Error invoking remote method '[^']*': Error: /

export const BACKEND_OUTCOME_UNKNOWN_CODE = 'backend_outcome_unknown'
export const BACKEND_OUTCOME_UNKNOWN_MESSAGE =
  'Orca restarted before it could confirm this. It may have been done.'

/** Electron keeps only an error's text, which a Git hook can print too, so a lost change answers as a value. */
export const lostAnswerReply = {
  ok: false,
  success: false,
  error: BACKEND_OUTCOME_UNKNOWN_MESSAGE,
  errorCode: BACKEND_OUTCOME_UNKNOWN_CODE
} as const

/** For calls whose own result cannot say so: turns that value back into a coded error. */
export async function orLostAnswer<T>(call: Promise<T>): Promise<T> {
  const reply = await call
  if (
    typeof reply === 'object' &&
    reply !== null &&
    'errorCode' in reply &&
    reply.errorCode === BACKEND_OUTCOME_UNKNOWN_CODE
  ) {
    throw Object.assign(new Error(BACKEND_OUTCOME_UNKNOWN_MESSAGE), {
      code: BACKEND_OUTCOME_UNKNOWN_CODE
    })
  }
  return reply
}

/** A change whose answer was lost: a finished answer, so offer no retry or repair. Never judged by text. */
export const isBackendOutcomeUnknown = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === BACKEND_OUTCOME_UNKNOWN_CODE

export function isForwardedCoreDisconnect(message: string): boolean {
  return unavailableMessages.has(message.replace(IPC_INVOKE_WRAPPER, ''))
}

export function coreIpcError(error: unknown): unknown {
  if (error instanceof Error && unavailableMessages.has(error.message)) {
    return Object.assign(new Error(error.message), {
      code: BACKEND_RUNTIME_UNAVAILABLE_CODE
    })
  }
  return error
}
