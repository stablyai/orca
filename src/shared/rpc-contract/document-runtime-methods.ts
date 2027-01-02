// Direct: small reads, status, streams. Changes and large content: main.
import type { RpcMethodName } from './rpc-params-catalog.generated'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD
} from '../backend/backend-document-ipc'

const reads: ReadonlySet<string> = new Set<RpcMethodName>([
  'status.get',
  'agentSession.currentRequests',
  'agentSession.conversationOutline'
])

// The subscription API also carries cancellable one-shot calls, including writes.
const streams: ReadonlySet<string> = new Set<RpcMethodName>([
  'agentSession.subscribe',
  'agentSession.subscribeStatus',
  'agentSession.subscribeTurnCompletions',
  'agentSession.subscribeAvailability',
  'layout.subscribe',
  'session.tabs.subscribe',
  'session.tabs.subscribeAll',
  'orchestration.workerDockSubscribe',
  'orchestration.workerApprovalsSubscribe',
  'terminal.subscribeClaudeAgentViews',
  'managedRuntime.subscribe',
  'agentCliUpdate.subscribe',
  'accounts.subscribe',
  'accounts.antigravityChatSignInSubscribe',
  'accounts.antigravityLoginSubscribe'
])

export function isDocumentRuntimeStream(method: unknown): boolean {
  return typeof method === 'string' && streams.has(method)
}

// Direct streams that renew with the same params after port loss; chat resumes from a moving cursor.
export function isRenewableDocumentStream(method: unknown): boolean {
  return typeof method === 'string' && streams.has(method) && method !== 'agentSession.subscribe'
}

export function isDocumentRuntimeMethod(operation: string, method: unknown): boolean {
  if (typeof method !== 'string') {
    return false
  }
  return (
    (operation === BACKEND_RUNTIME_CALL_METHOD && reads.has(method)) ||
    (operation === BACKEND_RUNTIME_SUBSCRIBE_METHOD && (streams.has(method) || reads.has(method)))
  )
}
