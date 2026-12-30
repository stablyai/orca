// `codex app-server`: answers what Orca asks of the process and hands each conversation to a wire.
import { codexForkHistory } from './codex-fork-history.ts'
import { randomUUID } from 'node:crypto'
import { createCodexWire, type CodexThread } from './codex-wire.ts'
import { asObject, asText, type JsonObject } from './json-lines.ts'
import { RpcError, serveJsonRpc } from './json-rpc.ts'
import type { LabProgram } from './lab-wire.ts'

const MODEL = 'gpt-5.6'
const CHAT_ID_SETTING = 'shell_environment_policy.set.ORCA_AGENT_SESSION_ID'

const MODELS = [
  { id: MODEL, name: 'GPT-5.6', isDefault: true },
  { id: 'gpt-5.6-mini', name: 'GPT-5.6 mini', isDefault: false }
].map(({ id, name, isDefault }) => ({
  id,
  model: id,
  displayName: name,
  description: 'A simulated model',
  hidden: false,
  isDefault,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: ['low', 'medium', 'high'].map((reasoningEffort) => ({
    reasoningEffort,
    description: ''
  })),
  serviceTiers: []
}))

const FACTS: Record<string, () => JsonObject> = {
  initialize: () => ({ userAgent: 'codex_cli_rs/0.170.0 (Orca chat lab)' }),
  'model/list': () => ({ data: MODELS, nextCursor: null }),
  'config/read': () => ({
    config: {
      model: null,
      model_reasoning_effort: null,
      model_provider: null,
      cli_auth_credentials_store: 'file',
      service_tier: null
    }
  }),
  'config/batchWrite': () => ({}),
  'account/read': () => ({
    account: { type: 'chatgpt', email: 'lab@example.com', planType: 'pro' },
    requiresOpenaiAuth: true
  }),
  'account/rateLimits/read': () => ({
    rateLimits: {
      limitId: 'codex',
      primary: {
        usedPercent: 12,
        windowDurationMins: 300,
        resetsAt: Math.round(Date.now() / 1000) + 7200
      },
      secondary: null,
      planType: 'pro'
    }
  }),
  'skills/list': () => ({ data: [] }),
  'skills/extraRoots/set': () => ({}),
  'hooks/list': () => ({ data: [] }),
  'mcpServerStatus/list': () => ({ data: [], nextCursor: null }),
  'thread/unsubscribe': () => ({})
}

export function runCodex({ workspace, openChat, scratch }: LabProgram): void {
  const history = codexForkHistory(scratch)
  const threads = new Map<string, CodexThread>()

  const openThread = (threadId: string, params: JsonObject): JsonObject => {
    const chatId = asText(asObject(params.config)[CHAT_ID_SETTING])
    if (!chatId) {
      throw new RpcError(-32600, 'The lab only opens conversations that belong to an Orca chat.')
    }
    openChat((host) => {
      const { wire, thread } = createCodexWire({
        rpc,
        host,
        chatId,
        threadId,
        workspace,
        onTurnFinished: history.finish,
        model: MODEL
      })
      threads.set(threadId, thread)
      return wire
    })
    return {
      thread: { id: threadId, turns: [], historyMode: 'paginated' },
      model: asText(params.model) || MODEL,
      reasoningEffort: 'medium',
      serviceTier: null,
      approvalPolicy: params.approvalPolicy ?? 'on-request',
      approvalsReviewer: 'user',
      sandbox: { type: 'readOnly' }
    }
  }

  const rpc = serveJsonRpc({}, (method, params) => {
    const historyAnswer = history.request(method, params)
    if (historyAnswer) {
      return historyAnswer
    }
    const fact = FACTS[method]
    if (fact) {
      return fact()
    }
    if (method === 'thread/start') {
      const threadId = randomUUID()
      const opened = openThread(threadId, params)
      setImmediate(() => rpc.notify('thread/started', { thread: { id: threadId } }))
      return opened
    }
    const threadId = asText(params.threadId)
    if (method === 'thread/resume') {
      return openThread(threadId, params)
    }
    if (method === 'thread/loaded/list') {
      return { data: [...threads.keys()], nextCursor: null }
    }
    const thread =
      threads.get(threadId) ?? [...threads.values()].find((entry) => entry.ownsWorker(threadId))
    const answer = thread?.answer(method, params)
    if (!answer) {
      throw new RpcError(-32601, `The lab does not simulate ${method}.`)
    }
    return answer
  })
}
