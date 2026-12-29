// Grok over the Agent Client Protocol, as recorded in src/main/acp/fixtures.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { asObject, asText, contentText, type JsonObject } from './json-lines.ts'
import { RpcError, type RpcServer } from './json-rpc.ts'
import { GROK_FAILURES, grokToolContent, grokToolFacts } from './grok-tools.ts'
import { grownContext } from './lab-wire.ts'
import type { Decision, LabWire, StreamedText, TurnEnd, WireHost, WireLane } from './lab-wire.ts'

export const GROK_MODEL = 'grok-4.7'
export const GROK_CONTEXT_WINDOW = 256_000

/** A prompt's response is held back until its turn ends. */
type HeldPrompt = { id: string; finish: (result: JsonObject) => void; fail: (error: Error) => void }

export type GrokChat = {
  wire: LabWire
  prompt: (params: JsonObject) => Promise<JsonObject>
  cancel: () => void
  stop: (id: string) => boolean
}

export function createGrokChat(
  rpc: RpcServer,
  host: WireHost,
  chatId: string,
  sessionId: string,
  workspace: string,
  scratch: string
): GrokChat {
  const prompts = new Map<string, HeldPrompt>()
  const asked = new Set<number>()
  const live = new Set<string>()
  let current = ''
  let startedAt = 0
  let tokens = 24_000
  let goal = ''

  const update = (body: JsonObject, session = sessionId): void =>
    rpc.notify('session/update', {
      sessionId: session,
      update: body,
      _meta: {
        totalTokens: tokens,
        eventId: randomUUID(),
        agentTimestampMs: Date.now(),
        promptId: current,
        turnStartMs: startedAt
      }
    })
  const notice = (body: JsonObject): void =>
    rpc.notify('_x.ai/session_notification', {
      sessionId,
      update: body,
      _meta: { eventId: randomUUID(), agentTimestampMs: Date.now() }
    })
  const toolMeta = (name: string, kind: string): JsonObject => ({
    'x.ai/tool': { version: 1, name, kind, namespace: 'grok_build', label: name, read_only: false }
  })

  const lane = (session: string): WireLane => {
    const stream = (kind: 'agent_message_chunk' | 'agent_thought_chunk'): StreamedText => ({
      append: (text) => update({ sessionUpdate: kind, content: { type: 'text', text } }, session),
      end: () => {}
    })
    return {
      text: () => stream('agent_message_chunk'),
      thought: () => stream('agent_thought_chunk'),
      tool: (call) => {
        const id = `call-${randomUUID()}`
        const { name, kind, title, input } = grokToolFacts(call)
        const facts = { toolCallId: id, _meta: toolMeta(name, kind) }
        update({ sessionUpdate: 'tool_call', title: name, rawInput: input, ...facts }, session)
        update(
          {
            sessionUpdate: 'tool_call_update',
            kind,
            title,
            status: 'in_progress',
            rawInput: input,
            ...facts
          },
          session
        )
        let output = ''
        return {
          id,
          append: (delta) => {
            output += delta
            update(
              {
                sessionUpdate: 'tool_call_update',
                toolCallId: id,
                status: 'in_progress',
                content: grokToolContent(call, output)
              },
              session
            )
          },
          end: (result) =>
            update(
              {
                sessionUpdate: 'tool_call_update',
                toolCallId: id,
                status: result.fails ? 'failed' : 'completed',
                content: result.fails
                  ? [{ type: 'content', content: { type: 'text', text: result.output } }]
                  : grokToolContent(call, result.output),
                rawOutput:
                  call.tool === 'command'
                    ? {
                        type: 'Bash',
                        output_for_prompt: result.output,
                        exit_code: result.exitCode,
                        command: call.command,
                        current_dir: workspace
                      }
                    : { type: 'Text', text: result.output }
              },
              session
            )
        }
      }
    }
  }
  const main = lane(sessionId)

  const ask = async (method: string, params: JsonObject): Promise<JsonObject> => {
    const { id, answer } = rpc.ask(method, { sessionId, ...params })
    asked.add(id)
    const reply = await answer
    asked.delete(id)
    return reply
  }

  const wire: LabWire = {
    agent: 'grok',
    chatId,
    main,
    openTurn: (message) => {
      // Grok gives the turns it starts itself an id of its own too.
      current = message?.id ?? `task-completed-${randomUUID()}`
      startedAt = Date.now()
      rpc.notify('_x.ai/queue/changed', { sessionId, entries: [], runningPromptId: current })
    },
    // Orca cancels the prompt itself before it sends the next one.
    steer: () => false,
    closeTurn: (end: TurnEnd) => {
      tokens = grownContext(tokens, GROK_CONTEXT_WINDOW)
      const held = prompts.get(current)
      prompts.delete(current)
      if (end.outcome === 'failed') {
        const error = end.failure
          ? GROK_FAILURES[end.failure]()
          : new RpcError(-32603, 'The simulated agent failed.')
        if (held) {
          held.fail(error)
          return
        }
        // A turn Grok started itself has no prompt to answer, so only a notice can end it.
        notice({
          sessionUpdate: 'turn_completed',
          prompt_id: current,
          stop_reason: 'error',
          agent_result: error.message,
          elapsed_ms: Date.now() - startedAt
        })
        return
      }
      const stopReason = end.outcome === 'completed' ? 'end_turn' : 'cancelled'
      notice({
        sessionUpdate: 'turn_completed',
        prompt_id: current,
        stop_reason: stopReason,
        elapsed_ms: Date.now() - startedAt
      })
      held?.finish({ stopReason, _meta: { promptId: current, totalTokens: tokens } })
    },
    subagent: ({ name, prompt, background }) => {
      const child = randomUUID()
      const call = `call-${randomUUID()}`
      const spawnedAt = Date.now()
      let used = 0
      let calls = 0
      const facts = { toolCallId: call, _meta: toolMeta('spawn_subagent', 'task') }
      const rawInput = { description: name, prompt, background }
      const finishCall = (rawOutput: JsonObject, text: string, failed: boolean): void =>
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId: call,
          status: failed ? 'failed' : 'completed',
          content: [{ type: 'content', content: { type: 'text', text } }],
          rawOutput
        })
      update({ sessionUpdate: 'tool_call', title: 'spawn_subagent', rawInput, ...facts })
      update({ sessionUpdate: 'tool_call_update', kind: 'other', title: name, rawInput, ...facts })
      const ids = {
        subagent_id: child,
        attempt_id: `at1.${child}`,
        parent_session_id: sessionId,
        child_session_id: child
      }
      live.add(child)
      notice({
        sessionUpdate: 'subagent_spawned',
        ...ids,
        parent_prompt_id: current,
        subagent_type: 'general-purpose',
        description: name,
        model: GROK_MODEL
      })
      if (background) {
        const text = `Subagent started in background.\nsubagent_id: ${child}\ndescription: ${name}`
        finishCall({ type: 'Text', text }, text, false)
      }
      update(
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: prompt } },
        child
      )
      return {
        id: child,
        lane: lane(child),
        progress: (_activity, total) => {
          used = total
          calls += 1
          notice({
            sessionUpdate: 'subagent_progress',
            ...ids,
            duration_ms: Date.now() - spawnedAt,
            turn_count: 1,
            tool_call_count: calls,
            tokens_used: used,
            context_window_tokens: GROK_CONTEXT_WINDOW
          })
        },
        end: (end, result) => {
          live.delete(child)
          if (end === 'completed') {
            update(
              { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result } },
              child
            )
          }
          notice({
            sessionUpdate: 'subagent_finished',
            ...ids,
            status: end === 'stopped' ? 'cancelled' : end,
            ...(end === 'completed' ? { output: result } : { error: result }),
            tool_calls: calls,
            turns: 1,
            duration_ms: Date.now() - spawnedAt,
            tokens_used: used,
            will_wake: background
          })
          if (!background) {
            finishCall(
              end === 'completed'
                ? { type: 'SubagentCompleted', subagent_id: child, output: result }
                : { type: 'Text', text: result },
              result,
              end !== 'completed'
            )
          }
        }
      }
    },
    background: ({ command, description }) => {
      const taskId = randomUUID()
      const call = `call-${randomUUID()}`
      mkdirSync(scratch, { recursive: true })
      const outputFile = path.join(scratch, `${taskId}.output`)
      writeFileSync(outputFile, '')
      let output = ''
      live.add(taskId)
      const facts = { toolCallId: call, _meta: toolMeta('run_terminal_command', 'execute') }
      const rawInput = { command, description, is_background: true }
      update({ sessionUpdate: 'tool_call', title: 'run_terminal_command', rawInput, ...facts })
      rpc.notify('_x.ai/task_backgrounded', {
        sessionId,
        update: {
          sessionUpdate: 'task_backgrounded',
          tool_call_id: call,
          task_id: taskId,
          command,
          cwd: workspace,
          output_file: outputFile,
          description
        }
      })
      const summary = `Background task ${taskId} started`
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId: call,
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: summary } }],
        rawOutput: {
          type: 'BackgroundTaskStarted',
          task_id: taskId,
          task_type: 'bash',
          output_file: outputFile,
          status: 'running',
          command,
          summary
        }
      })
      return {
        id: taskId,
        append: (delta) => {
          output += delta
          writeFileSync(outputFile, output)
        },
        end: (end) => {
          live.delete(taskId)
          rpc.notify('_x.ai/task_completed', {
            sessionId,
            update: {
              sessionUpdate: 'task_completed',
              task_snapshot: {
                task_id: taskId,
                command,
                cwd: workspace,
                output,
                output_file: outputFile,
                exit_code: end === 'completed' ? 0 : end === 'failed' ? 1 : null,
                signal: null,
                completed: true,
                kind: 'bash',
                explicitly_killed: end === 'stopped',
                description,
                is_backgrounded: true
              },
              will_wake: true
            }
          })
        }
      }
    },
    approve: async (tool, call): Promise<Decision> => {
      const { name, kind, title, input } = grokToolFacts(call)
      const reply = await ask('session/request_permission', {
        toolCall: {
          toolCallId: tool.id,
          title,
          kind,
          rawInput: input,
          _meta: toolMeta(name, kind)
        },
        options: [
          { optionId: 'allow-once', name: 'Yes, proceed', kind: 'allow_once' },
          {
            optionId: 'allow-always',
            name:
              call.tool === 'command'
                ? "Yes, and don't ask again for bash commands"
                : "Yes, and don't ask again for edits",
            kind: 'allow_always'
          },
          { optionId: 'reject-once', name: 'No, and tell Grok what to do', kind: 'reject_once' }
        ]
      })
      const outcome = asObject(reply.outcome)
      return outcome.outcome !== 'selected'
        ? 'cancel'
        : asText(outcome.optionId).startsWith('allow')
          ? 'allow'
          : 'deny'
    },
    ask: async (questions) => {
      const reply = await ask('_x.ai/ask_user_question', {
        toolCallId: `call-${randomUUID()}`,
        questions: questions.map(({ question, multiple, options }) => ({
          question,
          multiSelect: multiple ?? false,
          options: options.map(({ label, description }) => ({ label, description }))
        }))
      })
      const notes = asObject(reply.annotations)
      // A typed answer arrives as "Other", with its words in the notes.
      const chosen = Object.entries(asObject(reply.answers)).flatMap(([question, answer]) =>
        [answer]
          .flat()
          .map(
            (label) =>
              (label === 'Other' && asText(asObject(notes[question]).notes)) || String(label)
          )
      )
      return chosen.length > 0 ? chosen.join(', ') : null
    },
    proposePlan: async (markdown) => {
      const id = `call-${randomUUID()}`
      const facts = { toolCallId: id, _meta: toolMeta('exit_plan_mode', 'exit_plan') }
      update({ sessionUpdate: 'tool_call', title: 'exit_plan_mode', rawInput: {}, ...facts })
      // Orca shows the plan and always answers that Grok should wait for the next message.
      const { outcome } = await ask('_x.ai/exit_plan_mode', {
        toolCallId: id,
        planContent: markdown
      })
      update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' })
      return outcome === 'approved' ? 'allow' : 'deny'
    },
    cancelPrompts: () =>
      asked.forEach((id) => {
        rpc.notify('$/cancel_request', { requestId: id })
        rpc.withdraw(id, { outcome: { outcome: 'cancelled' } })
      }),
    plan: (steps) => {
      const status = { pending: 'pending', running: 'in_progress', done: 'completed' } as const
      const id = `call-${randomUUID()}`
      update({
        sessionUpdate: 'tool_call',
        toolCallId: id,
        title: 'todo_write',
        rawInput: {
          todos: steps.map((step) => ({ content: step.text, status: status[step.status] }))
        },
        _meta: toolMeta('TodoWrite', 'other')
      })
      update({
        sessionUpdate: 'plan',
        entries: steps.map((step) => ({
          content: step.text,
          priority: 'medium',
          status: status[step.status]
        }))
      })
      update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' })
    },
    goal: (objective) => {
      goal = objective ?? goal
      notice({
        sessionUpdate: 'goal_updated',
        goal_id: `goal-${sessionId}`,
        objective: goal,
        status: objective ? 'active' : 'cleared',
        tokens_used: 0,
        elapsed_ms: 0
      })
    },
    // Orca shows nothing while Grok retries, so no action here offers it.
    retry: () => {},
    compact: () => ({
      end: () => {
        tokens = 20_000
        update({ sessionUpdate: 'usage_update', used: tokens, size: GROK_CONTEXT_WINDOW })
      }
    }),
    contextUsed: (percent) => {
      tokens = Math.round((GROK_CONTEXT_WINDOW * percent) / 100)
      update({ sessionUpdate: 'usage_update', used: tokens, size: GROK_CONTEXT_WINDOW })
    }
  }
  return {
    wire,
    prompt: (params) =>
      new Promise((finish, fail) => {
        const id = asText(asObject(params._meta).promptId) || randomUUID()
        prompts.set(id, { id, finish, fail })
        host.message({ id, text: contentText(params.prompt), content: params.prompt })
      }),
    cancel: host.interrupt,
    stop: (id) => {
      if (!live.has(id)) {
        return false
      }
      host.stopTask(id)
      return true
    }
  }
}
