// `grok agent stdio`: answers what Orca asks of the process and hands its conversation to a wire.
import { randomUUID } from 'node:crypto'
import { createGrokChat, GROK_CONTEXT_WINDOW, GROK_MODEL, type GrokChat } from './grok-wire.ts'
import { asText, type JsonObject } from './json-lines.ts'
import { RpcError, serveJsonRpc } from './json-rpc.ts'
import type { LabProgram } from './lab-wire.ts'

const MODELS = {
  currentModelId: GROK_MODEL,
  availableModels: [
    {
      modelId: GROK_MODEL,
      name: 'Grok 4.7',
      description: 'A simulated model',
      _meta: {
        totalContextTokens: GROK_CONTEXT_WINDOW,
        agentType: 'grok-build-plan',
        supportsReasoningEffort: true,
        reasoningEffort: 'high',
        reasoningEfforts: ['high', 'medium', 'low'].map((id) => ({
          id,
          value: id,
          label: `${id[0]?.toUpperCase()}${id.slice(1)}`,
          description: '',
          default: id === 'high'
        }))
      }
    }
  ]
}

export function runGrok({ workspace, scratch, openChat }: LabProgram): void {
  const chats = new Map<string, GrokChat>()
  const chatId = process.env.ORCA_AGENT_SESSION_ID

  const openSession = (sessionId: string): JsonObject => {
    // Without a chat id Orca is only reading the model list.
    if (chatId) {
      openChat((host) => {
        const chat = createGrokChat(rpc, host, chatId, sessionId, workspace, scratch)
        chats.set(sessionId, chat)
        return chat.wire
      })
    }
    return { sessionId, models: MODELS, configOptions: [] }
  }

  const rpc = serveJsonRpc({ jsonrpc: '2.0' }, (method, params) => {
    const chat = chats.get(asText(params.sessionId))
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            mcpCapabilities: { http: true, sse: true },
            sessionCapabilities: { list: {}, resume: {}, close: {} }
          },
          authMethods: [{ id: 'grok.com', name: 'Grok', description: 'Sign in with Grok' }],
          _meta: {
            agentVersion: '1.0.77',
            grokShell: true,
            modelState: MODELS,
            availableCommands: [{ name: 'compact', description: 'Shorten the history' }]
          }
        }
      case 'session/new':
        return openSession(randomUUID())
      case 'session/load':
      case 'session/resume':
        return openSession(asText(params.sessionId))
      case 'session/prompt':
        if (chat) {
          return chat.prompt(params)
        }
        break
      case 'session/cancel':
        chat?.cancel()
        return {}
      case 'authenticate':
      case 'session/close':
      case 'session/set_model':
      case 'session/set_mode':
        return {}
      case '_x.ai/subagent/cancel': {
        const id = asText(params.subagentId)
        if (!id) {
          // Orca probes with no id to learn that this Grok can stop sub-agents.
          throw new RpcError(-32602, 'Invalid params', 'missing field `subagentId`')
        }
        return {
          result: { subagentId: id, cancelled: [...chats.values()].some((entry) => entry.stop(id)) }
        }
      }
      case '_x.ai/task/kill': {
        const id = asText(params.taskId)
        if (!id) {
          throw new RpcError(-32602, 'Invalid params', 'missing field `taskId`')
        }
        const killed = [...chats.values()].some((entry) => entry.stop(id))
        return { result: { taskId: id, outcome: killed ? 'killed' : 'not_found' } }
      }
    }
    throw new RpcError(-32601, `The lab does not simulate ${method}.`)
  })
}
