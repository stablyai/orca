// Tracking of non-daemon background `run_command` tasks and undelivered stop notices.

import { describeToolCall } from './antigravity-swarm-transcript-summary'

const BACKGROUND_TASK_RE = /background task with task id: (\S+)/
const TASKS_STOPPED_RE =
  /^\[Notice\] All your (?:subagents and )?background tasks have been stopped/
const SYSTEM_MSG_TAG = '\n<SYSTEM_MESSAGE>\n'
const MESSAGE_ENVELOPE_RE =
  /^\[Message\] (?:timestamp=\S+ )?sender=(\S+) (?:priority=\S+ )?content=([\s\S]*)$/

export type UndeliveredStopNotice = { all: boolean; taskId: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function scalarToString(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

export function unquoteScalar(value: unknown): string {
  if (typeof value !== 'string') {
    return scalarToString(value)
  }
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return scalarToString(JSON.parse(trimmed))
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

export function stopNoticeFromMessage(sender: string, content: string): UndeliveredStopNotice {
  return {
    all: sender === 'system' && TASKS_STOPPED_RE.test(content),
    taskId: sender && content.startsWith(`Task id "${sender}" `) ? sender : ''
  }
}

function stopNoticeFromSystemStep(stepContent: string): UndeliveredStopNotice | null {
  let body = stepContent
  if (body.startsWith('The following is a <SYSTEM_MESSAGE>')) {
    const tag = body.indexOf(SYSTEM_MSG_TAG)
    if (tag !== -1) {
      body = body.slice(tag + SYSTEM_MSG_TAG.length)
    }
  }
  const match = MESSAGE_ENVELOPE_RE.exec(body)
  return match ? stopNoticeFromMessage(match[1], match[2]) : null
}

/** `[taskId, label]` pairs of non-daemon `run_command` calls still running in the background. */
export function extractRunningBackgroundCommands(
  lines: readonly string[]
): [taskId: string, label: string][] {
  if (!lines.some((line) => BACKGROUND_TASK_RE.test(line))) {
    return []
  }
  const running = new Map<string, string>()
  let calls: unknown[] = []
  let plannerIndex = Number.NaN
  let resultCount = 0

  for (const line of lines) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(parsed)) {
      continue
    }
    const content = typeof parsed.content === 'string' ? parsed.content : ''
    if (parsed.type === 'PLANNER_RESPONSE') {
      calls = Array.isArray(parsed.tool_calls) ? parsed.tool_calls : []
      plannerIndex = typeof parsed.step_index === 'number' ? parsed.step_index : Number.NaN
      resultCount = 0
    } else if (parsed.type === 'GENERIC') {
      const stepIndex = typeof parsed.step_index === 'number' ? parsed.step_index : Number.NaN
      const byIndex = Number.isInteger(stepIndex) && Number.isInteger(plannerIndex)
      const call = calls[byIndex ? stepIndex - plannerIndex - 1 : resultCount]
      resultCount += 1
      if (isRecord(call)) {
        const args = isRecord(call.args) ? call.args : {}
        if (
          call.name === 'manage_task' &&
          parsed.status === 'DONE' &&
          unquoteScalar(args.Action) === 'kill'
        ) {
          const killed = unquoteScalar(args.TaskId)
          for (const id of running.keys()) {
            if (id === killed || id.endsWith(`/${killed}`)) {
              running.delete(id)
            }
          }
        }
        const taskId =
          parsed.status === 'RUNNING' ? (BACKGROUND_TASK_RE.exec(content)?.[1] ?? '') : ''
        if (taskId && call.name === 'run_command' && unquoteScalar(args.IsDaemon) !== 'true') {
          running.set(taskId, describeToolCall(call))
        }
      }
    } else if (parsed.type === 'SYSTEM_MESSAGE') {
      const stop = stopNoticeFromSystemStep(content)
      if (stop?.all) {
        running.clear()
      } else if (stop?.taskId) {
        running.delete(stop.taskId)
      }
    }
  }
  return [...running.entries()]
}

export function applyUndeliveredStopsToBackgroundCommands(
  commands: readonly [taskId: string, label: string][],
  stops: readonly UndeliveredStopNotice[]
): [taskId: string, label: string][] {
  if (commands.length === 0 || stops.length === 0) {
    return [...commands]
  }
  const active = new Set(commands.map(([taskId]) => taskId))
  for (const stop of stops) {
    if (stop.all) {
      return []
    }
    if (stop.taskId && active.delete(stop.taskId) && active.size === 0) {
      return []
    }
  }
  return active.size === commands.length
    ? [...commands]
    : commands.filter(([taskId]) => active.has(taskId))
}
