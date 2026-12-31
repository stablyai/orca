// Claude Code's stream-json protocol, as recorded in src/main/claude/__fixtures__.
import { randomUUID } from 'node:crypto'
import type { LabFailure } from '../scenarios/lab-script.ts'
import { createClaudeFrames } from './claude-frames.ts'
import { createClaudeTasks } from './claude-tasks.ts'
import { CLAUDE_FAILURES, claudeToolUse } from './claude-tools.ts'
import {
  CLAUDE_CONTEXT_WINDOW,
  CLAUDE_INITIALIZE,
  claudeInit,
  claudeModelId
} from './claude-session-facts.ts'
import {
  asObject,
  asText,
  contentText,
  readJsonLines,
  writeJsonLine,
  type JsonObject
} from './json-lines.ts'
import { grownContext } from './lab-wire.ts'
import type { Decision, LabProgram, LabWire, IncomingMessage, WireHost } from './lab-wire.ts'

const RESETS_IN_S = 2 * 60 * 60

export function runClaude({ args, scratch, openChat }: LabProgram): void {
  openChat((host) => createClaudeWire(host, args, scratch))
}

function createClaudeWire(host: WireHost, args: string[], scratch: string): LabWire {
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(name)
    return (
      args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ??
      (index === -1 ? undefined : args[index + 1])
    )
  }
  const sessionId = flag('--session-id') ?? flag('--resume') ?? randomUUID()
  const frames = createClaudeFrames(sessionId)
  const { context, send, system, lifecycle, usage, assistant, toolResult, echo, nextToolId } =
    frames
  const answers = new Map<string, (response: JsonObject) => void>()
  const queuedIds: string[] = []
  let permissionMode = flag('--permission-mode') ?? 'default'
  let effort = flag('--effort') ?? 'medium'
  context.model = claudeModelId(flag('--model') ?? '')
  let openedBy: IncomingMessage | null = null
  let restarting = false
  let todoCount = 0
  let startedAt = 0

  const request = (body: JsonObject): Promise<JsonObject> => {
    const id = randomUUID()
    system('session_state_changed', { state: 'requires_action' })
    writeJsonLine({ type: 'control_request', request_id: id, request: body })
    return new Promise((resolve) => {
      answers.set(id, (response) => {
        system('session_state_changed', { state: 'running' })
        resolve(response)
      })
    })
  }

  const result = (fields: JsonObject): void =>
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      stop_reason: 'end_turn',
      duration_ms: Date.now() - startedAt,
      duration_api_ms: Date.now() - startedAt,
      num_turns: 1,
      result: '',
      usage: usage(),
      modelUsage: { [context.model]: { contextWindow: CLAUDE_CONTEXT_WINDOW } },
      permission_denials: [],
      ...(openedBy ? { user_message_uuid: openedBy.id, user_message_uuids: [openedBy.id] } : {}),
      ...fields
    })

  const failTurn = (failure: LabFailure | null): void => {
    if (!failure) {
      result({
        subtype: 'error_during_execution',
        is_error: true,
        terminal_reason: 'error',
        errors: ['The simulated agent failed.']
      })
      return
    }
    const { text, status, error, synthetic } = CLAUDE_FAILURES[failure]
    if (failure === 'usage-limit') {
      send({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'rejected',
          rateLimitType: 'five_hour',
          resetsAt: Math.round(Date.now() / 1000) + RESETS_IN_S,
          utilization: 1
        }
      })
    }
    assistant(null, [{ type: 'text', text }], {
      ...(synthetic ? { model: '<synthetic>' } : {}),
      ...(error ? { error } : {}),
      is_api_error_message: true
    })
    result({
      is_error: true,
      terminal_reason: 'api_error',
      result: text,
      ...(status ? { api_error_status: status } : {})
    })
  }

  const answerControl = (id: string, body: JsonObject): void => {
    const reply = (response: JsonObject): void =>
      writeJsonLine({
        type: 'control_response',
        response: { subtype: 'success', request_id: id, response }
      })
    switch (body.subtype) {
      case 'initialize':
        reply({ ...CLAUDE_INITIALIZE, current_permission_mode: permissionMode })
        system('init', claudeInit(context.model, permissionMode))
        break
      case 'list_models':
        reply({ models: CLAUDE_INITIALIZE.models })
        break
      case 'get_settings':
        reply({
          effective: {},
          sources: [],
          applied: { model: context.model, effort, advisor: null, ultracode: false }
        })
        break
      case 'mcp_status':
        reply({
          mcpServers: [
            { name: 'design-notes', status: 'connected', scope: 'user' },
            { name: 'issue-tracker', status: 'needs-auth', scope: 'user' }
          ]
        })
        break
      case 'get_context_usage':
        reply({
          model: context.model,
          totalTokens: context.tokens,
          maxTokens: CLAUDE_CONTEXT_WINDOW,
          rawMaxTokens: CLAUDE_CONTEXT_WINDOW,
          percentage: Math.round((context.tokens / CLAUDE_CONTEXT_WINDOW) * 100),
          isAutoCompactEnabled: true,
          autoCompactThreshold: CLAUDE_CONTEXT_WINDOW * 0.9,
          categories: [
            { id: 'system_prompt', name: 'System prompt', tokens: 6000 },
            { id: 'tools', name: 'Tools', tokens: 12_000 },
            { id: 'messages', name: 'Messages', tokens: Math.max(0, context.tokens - 18_000) }
          ]
        })
        break
      case 'set_permission_mode':
        permissionMode = asText(body.mode) || permissionMode
        reply({})
        system('status', { status: null, permissionMode })
        break
      case 'set_model':
        context.model = claudeModelId(asText(body.model))
        reply({})
        break
      case 'apply_flag_settings':
        effort = asText(asObject(body.settings).effortLevel) || effort
        reply({})
        break
      case 'stop_task':
        reply({})
        host.stopTask(asText(body.task_id))
        break
      case 'interrupt': {
        const cancelled = queuedIds.splice(0)
        cancelled.forEach((queued) => lifecycle(queued, 'cancelled'))
        reply({ still_queued: [], cancelled })
        host.interrupt()
        break
      }
      default:
        reply({})
    }
  }

  readJsonLines((frame) => {
    if (frame.type === 'control_request') {
      answerControl(asText(frame.request_id), asObject(frame.request))
    } else if (frame.type === 'control_response') {
      const response = asObject(frame.response)
      const id = asText(response.request_id)
      answers.get(id)?.(asObject(response.response))
      answers.delete(id)
    } else if (frame.type === 'user') {
      const { content } = asObject(frame.message)
      host.message({ id: asText(frame.uuid), text: contentText(content), content })
    }
  })

  const permission = async (
    toolId: string,
    name: string,
    input: JsonObject
  ): Promise<{ decision: Decision; response: JsonObject }> => {
    const response = await request({
      subtype: 'can_use_tool',
      tool_name: name,
      display_name: name,
      input,
      permission_suggestions:
        name === 'Bash'
          ? [
              {
                type: 'addRules',
                rules: [{ toolName: 'Bash', ruleContent: asText(input.command) }],
                behavior: 'allow',
                destination: 'localSettings'
              }
            ]
          : [],
      tool_use_id: toolId
    })
    const decision =
      response.behavior === 'allow' ? 'allow' : response.interrupt === true ? 'cancel' : 'deny'
    return { decision, response }
  }

  return {
    agent: 'claude',
    chatId: process.env.ORCA_AGENT_SESSION_ID ?? sessionId,
    main: frames.lane(null),
    ...createClaudeTasks(frames, scratch),
    openTurn: (message) => {
      openedBy = message
      startedAt = Date.now()
      restarting = false
      system('session_state_changed', { state: 'running' })
      if (message) {
        const queued = queuedIds.indexOf(message.id)
        if (queued === -1) {
          lifecycle(message.id, 'queued')
        } else {
          queuedIds.splice(queued, 1)
        }
        lifecycle(message.id, 'started')
      }
      system('init', claudeInit(context.model, permissionMode))
      system('status', { status: 'requesting' })
      if (message) {
        echo(message)
      }
    },
    steer: (message) => {
      // Claude Code ends the running step and answers in a new one, without going idle.
      lifecycle(message.id, 'queued')
      queuedIds.push(message.id)
      restarting = true
      return false
    },
    closeTurn: (end) => {
      context.tokens = grownContext(context.tokens, CLAUDE_CONTEXT_WINDOW)
      if (end.outcome === 'completed') {
        result({})
      } else if (end.outcome === 'interrupted') {
        if (!restarting) {
          send({
            type: 'user',
            parent_tool_use_id: null,
            message: {
              role: 'user',
              content: [{ type: 'text', text: '[Request interrupted by user]' }]
            }
          })
        }
        result({
          subtype: 'error_during_execution',
          is_error: true,
          terminal_reason: 'aborted_streaming',
          stop_reason: null,
          errors: []
        })
      } else {
        failTurn(end.failure)
      }
      if (openedBy) {
        lifecycle(openedBy.id, end.outcome === 'interrupted' ? 'cancelled' : 'completed')
      }
      openedBy = null
      if (!restarting) {
        system('session_state_changed', { state: 'idle' })
      }
    },
    approve: async (tool, call) => {
      const { name, input } = claudeToolUse(call)
      return (await permission(tool.id, name, input)).decision
    },
    ask: async (questions) => {
      const input = {
        questions: questions.map((entry) => ({
          question: entry.question,
          header: entry.title,
          multiSelect: entry.multiple ?? false,
          options: entry.options
        }))
      }
      const toolId = nextToolId()
      assistant(null, [{ type: 'tool_use', id: toolId, name: 'AskUserQuestion', input }])
      const { decision, response } = await permission(toolId, 'AskUserQuestion', input)
      const chosen = asObject(asObject(response.updatedInput).answers)
      const answer = Object.entries(chosen)
        .map(([question, value]) => `"${question}"="${String(value)}"`)
        .join(', ')
      toolResult(
        null,
        toolId,
        decision === 'allow'
          ? `User has answered your questions: ${answer}`
          : 'The user declined to answer.',
        decision !== 'allow',
        decision === 'allow' ? { questions: input.questions, answers: chosen } : null
      )
      return decision === 'allow' ? Object.values(chosen).map(String).join(', ') : null
    },
    proposePlan: async (markdown) => {
      const toolId = nextToolId()
      const input = { plan: markdown }
      assistant(null, [{ type: 'tool_use', id: toolId, name: 'ExitPlanMode', input }])
      const { decision } = await permission(toolId, 'ExitPlanMode', input)
      toolResult(
        null,
        toolId,
        decision === 'allow'
          ? 'User has approved your plan. You can now start coding.'
          : 'The user does not want to proceed with this plan.',
        decision !== 'allow',
        null
      )
      return decision
    },
    cancelPrompts: () => {
      for (const [id, answer] of answers) {
        writeJsonLine({ type: 'control_cancel_request', request_id: id })
        answer({ behavior: 'deny', interrupt: true })
      }
      answers.clear()
    },
    plan: (steps) => {
      const id = `${nextToolId()}_${(todoCount += 1)}`
      const status = { pending: 'pending', running: 'in_progress', done: 'completed' } as const
      assistant(null, [
        {
          type: 'tool_use',
          id,
          name: 'TodoWrite',
          input: {
            todos: steps.map((step) => ({
              content: step.text,
              activeForm: step.text,
              status: status[step.status]
            }))
          }
        }
      ])
      toolResult(null, id, 'Todos have been modified successfully.', false, null)
    },
    goal: (objective) =>
      assistant(
        null,
        [{ type: 'text', text: objective ? `Goal set: ${objective}` : 'Goal cleared' }],
        {
          model: '<synthetic>'
        }
      ),
    retry: (attempt, of) =>
      system('api_retry', {
        attempt,
        max_retries: of,
        retry_delay_ms: 2500,
        error_status: 529,
        error: 'overloaded'
      }),
    compact: () => {
      const before = context.tokens
      system('status', { status: 'compacting' })
      return {
        end: () => {
          context.tokens = 20_000
          system('compact_boundary', {
            compact_metadata: { trigger: 'auto', pre_tokens: before, post_tokens: context.tokens }
          })
          system('status', { status: null })
        }
      }
    },
    contextUsed: (percent) => {
      context.tokens = Math.round((CLAUDE_CONTEXT_WINDOW * percent) / 100)
    }
  }
}
