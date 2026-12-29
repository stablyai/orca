import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ClaudeFrames } from './claude-frames.ts'
import { CLAUDE_MODEL } from './claude-session-facts.ts'
import type { JsonObject } from './json-lines.ts'
import type { LabWire } from './lab-wire.ts'

/** Sub-agents and background commands. `scratch` is where Claude Code writes a command's output. */
export function createClaudeTasks(
  { send, system, assistant, toolResult, nextToolId, lane }: ClaudeFrames,
  scratch: string
): Pick<LabWire, 'subagent' | 'background'> {
  /** Everything running in the background; each notice lists all of it. */
  const roster = new Map<string, JsonObject>()
  const publishRoster = (): void =>
    system('background_tasks_changed', { tasks: [...roster.values()] })

  return {
    subagent: ({ name, prompt, background }) => {
      const toolId = nextToolId()
      const taskId = `a${randomUUID().replaceAll('-', '').slice(0, 16)}`
      const startedAt = Date.now()
      let toolUses = 0
      let used = 0
      assistant(null, [
        {
          type: 'tool_use',
          id: toolId,
          name: 'Agent',
          input: {
            description: name,
            subagent_type: 'general-purpose',
            prompt,
            run_in_background: background
          }
        }
      ])
      if (background) {
        roster.set(taskId, { task_id: taskId, task_type: 'local_agent', description: name })
        publishRoster()
      }
      const facts = { task_id: taskId, tool_use_id: toolId }
      system('task_started', {
        ...facts,
        description: name,
        subagent_type: 'general-purpose',
        is_backgrounded: background,
        spawn_depth: 1,
        task_type: 'local_agent',
        prompt
      })
      if (background) {
        toolResult(null, toolId, `Async agent launched successfully.\nagentId: ${taskId}`, false, {
          isAsync: true,
          status: 'async_launched',
          agentId: taskId,
          description: name,
          prompt
        })
      }
      send({
        type: 'user',
        parent_tool_use_id: toolId,
        message: { role: 'user', content: [{ type: 'text', text: prompt }] }
      })
      const taskUsage = (): JsonObject => ({
        total_tokens: used,
        tool_uses: toolUses,
        duration_ms: Date.now() - startedAt
      })
      return {
        id: taskId,
        lane: lane(toolId),
        progress: (activity, total) => {
          used = total
          toolUses += 1
          system('task_progress', {
            ...facts,
            description: activity,
            subagent_type: 'general-purpose',
            usage: taskUsage()
          })
        },
        end: (end, summary) => {
          system('task_updated', { task_id: taskId, patch: { status: end, end_time: Date.now() } })
          system('task_notification', {
            ...facts,
            status: end,
            output_file: '',
            summary,
            ...(end === 'failed' ? { error: summary } : {}),
            usage: taskUsage()
          })
          if (background) {
            roster.delete(taskId)
            publishRoster()
            return
          }
          toolResult(null, toolId, [{ type: 'text', text: summary }], end !== 'completed', {
            agentId: taskId,
            status: end,
            resolvedModel: CLAUDE_MODEL,
            totalTokens: used,
            totalToolUseCount: toolUses,
            content: [{ type: 'text', text: summary }]
          })
        }
      }
    },
    background: ({ command, description, monitor }) => {
      const toolId = nextToolId()
      const taskId = `b${randomUUID().slice(0, 8)}`
      mkdirSync(scratch, { recursive: true })
      const outputFile = path.join(scratch, `${taskId}.output`)
      writeFileSync(outputFile, '')
      assistant(null, [
        {
          type: 'tool_use',
          id: toolId,
          name: monitor ? 'Monitor' : 'Bash',
          input: { command, description, ...(monitor ? {} : { run_in_background: true }) }
        }
      ])
      const facts = { task_id: taskId, tool_use_id: toolId }
      roster.set(taskId, { task_id: taskId, task_type: 'local_bash', description })
      publishRoster()
      system('task_started', {
        ...facts,
        description,
        is_backgrounded: true,
        task_type: 'local_bash'
      })
      toolResult(
        null,
        toolId,
        monitor
          ? `Monitor started (task ${taskId}).`
          : `Command running in background with ID: ${taskId}. Output is being written to: ${outputFile}`,
        false,
        monitor
          ? { taskId, timeoutMs: 300_000, persistent: false }
          : { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: taskId }
      )
      return {
        id: taskId,
        append: (delta) => writeFileSync(outputFile, delta, { flag: 'a' }),
        end: (end) => {
          roster.delete(taskId)
          publishRoster()
          system('task_updated', { task_id: taskId, patch: { status: end, end_time: Date.now() } })
          system('task_notification', {
            ...facts,
            status: end,
            output_file: outputFile,
            summary: `Background command "${description}" ${end === 'completed' ? 'completed (exit code 0)' : end === 'failed' ? 'failed with exit code 1' : 'was stopped'}`
          })
        }
      }
    }
  }
}
