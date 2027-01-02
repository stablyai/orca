import { randomUUID } from 'node:crypto'
import { CLAUDE_MODEL } from './claude-session-facts.ts'
import { claudeToolPayload, claudeToolUse } from './claude-tools.ts'
import { writeJsonLine, type JsonObject } from './json-lines.ts'
import type { IncomingMessage, StreamedText, WireLane } from './lab-wire.ts'

export type ClaudeFrames = ReturnType<typeof createClaudeFrames>

/** The stream-json lines every part of a Claude session is written with. */
export function createClaudeFrames(sessionId: string) {
  /** The model and what the conversation holds; every message reports them. */
  const context = { tokens: 24_000, model: CLAUDE_MODEL }

  const send = (frame: JsonObject): void =>
    writeJsonLine({ ...frame, uuid: frame.uuid ?? randomUUID(), session_id: sessionId })
  const system = (subtype: string, fields: JsonObject = {}): void =>
    send({ type: 'system', subtype, ...fields })
  const lifecycle = (id: string, state: string): void =>
    send({ type: 'command_lifecycle', command_uuid: id, state })
  const usage = (): JsonObject => ({
    input_tokens: 4,
    cache_creation_input_tokens: 900,
    cache_read_input_tokens: context.tokens,
    output_tokens: 160
  })
  const assistant = (
    parent: string | null,
    content: JsonObject[],
    { id = `msg_${randomUUID()}`, model = context.model, ...extra }: JsonObject = {}
  ): void =>
    send({
      type: 'assistant',
      parent_tool_use_id: parent,
      message: { id, type: 'message', role: 'assistant', model, content, usage: usage() },
      ...extra
    })
  const toolResult = (
    parent: string | null,
    id: string,
    content: unknown,
    isError: boolean,
    payload: JsonObject | null
  ): void =>
    send({
      type: 'user',
      parent_tool_use_id: parent,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }]
      },
      ...(payload ? { tool_use_result: payload } : {})
    })
  const echo = (message: IncomingMessage): void =>
    send({
      type: 'user',
      uuid: message.id,
      isReplay: true,
      parent_tool_use_id: null,
      message: { role: 'user', content: message.content }
    })
  const nextToolId = (): string => `toolu_${randomUUID().replaceAll('-', '')}`

  /** `ownModel`: a sub-agent keeps the model it started with. */
  const lane = (parent: string | null, ownModel?: string): WireLane => {
    const stream = (kind: 'text' | 'thinking'): StreamedText => {
      const model = ownModel ?? context.model
      const id = `msg_${randomUUID()}`
      const event = (body: JsonObject): void =>
        send({ type: 'stream_event', parent_tool_use_id: parent, event: body })
      let said = ''
      event({
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          usage: usage()
        }
      })
      event({ type: 'content_block_start', index: 0, content_block: { type: kind, [kind]: '' } })
      return {
        append: (delta) => {
          said += delta
          event({
            type: 'content_block_delta',
            index: 0,
            delta: { type: `${kind}_delta`, [kind]: delta }
          })
        },
        end: () => {
          assistant(
            parent,
            [
              kind === 'text'
                ? { type: 'text', text: said }
                : { type: 'thinking', thinking: said, signature: 'lab' }
            ],
            { id, model }
          )
          event({ type: 'content_block_stop', index: 0 })
          event({ type: 'message_delta', delta: { stop_reason: null }, usage: usage() })
          event({ type: 'message_stop' })
        }
      }
    }
    return {
      text: () => stream('text'),
      thought: () => stream('thinking'),
      tool: (call) => {
        const id = nextToolId()
        assistant(parent, [{ type: 'tool_use', id, ...claudeToolUse(call) }], {
          model: ownModel ?? context.model
        })
        return {
          id,
          // Claude Code reports a command's output only when it ends.
          append: () => {},
          end: ({ output, fails, exitCode }) => {
            const text =
              fails && call.tool === 'command' ? `Exit code ${exitCode}\n${output}` : output
            toolResult(
              parent,
              id,
              text || '(No output)',
              fails,
              fails ? null : claudeToolPayload(call, output)
            )
          }
        }
      }
    }
  }
  return { context, send, system, lifecycle, usage, assistant, toolResult, echo, nextToolId, lane }
}
