import { isPlainRecord } from '../../validation/plain-record'
import { pluginContextMarker } from './plugin-context-marker'

function parseObject(line: string) {
  try {
    const value: unknown = JSON.parse(line)
    return isPlainRecord(value) ? value : null
  } catch {
    return null
  }
}

function claudeMarker(frame: Record<string, unknown>, progress = false) {
  const event = frame.hook_event
  if (
    (!progress && frame.outcome !== 'success') ||
    (event !== 'SessionStart' && event !== 'UserPromptSubmit')
  ) {
    return null
  }
  let first
  for (const output of [frame.stdout, frame.output]) {
    if (typeof output !== 'string') {
      continue
    }
    const hook = parseObject(output)?.hookSpecificOutput
    if (isPlainRecord(hook) && hook.hookEventName === event) {
      const marker = pluginContextMarker(hook.additionalContext)
      if (marker && !marker.only) {
        return marker
      }
      first ??= marker
    }
  }
  return first ?? null
}

function codexRun(
  payload: Record<string, unknown>
): { run: Record<string, unknown>; entries: unknown[] } | null {
  const run = payload.run
  return isPlainRecord(run) &&
    run.status === 'completed' &&
    (run.eventName === 'sessionStart' || run.eventName === 'userPromptSubmit') &&
    Array.isArray(run.entries)
    ? { run, entries: run.entries }
    : null
}

function entryMarker(entry: unknown) {
  return isPlainRecord(entry) && entry.kind === 'context' ? pluginContextMarker(entry.text) : null
}

export function pluginContextRow(provider: string, kind: string, payload: unknown) {
  if (!isPlainRecord(payload)) {
    return null
  }
  if (provider === 'claude' && kind === 'message:system:hook_response') {
    return claudeMarker(payload)
  }
  if (provider === 'codex' && kind === 'notification:hook/completed') {
    const context = codexRun(payload)
    if (context) {
      let first
      for (const entry of context.entries) {
        const marker = entryMarker(entry)
        if (marker && !marker.only) {
          return marker
        }
        first ??= marker
      }
      return first ?? null
    }
  }
  return null
}

// Relay replay only needs the marker. The agent already consumed the private context.
export function omitPluginContext(line: string): string {
  // The prefix is ASCII, so JSON can only hide its spelling with Unicode escapes.
  if (!line.includes('[orca-context:') && !line.includes('\\u')) {
    return line
  }
  const frame = parseObject(line)
  if (
    frame?.type === 'system' &&
    (frame.subtype === 'hook_response' || frame.subtype === 'hook_progress')
  ) {
    const marker = claudeMarker(frame, frame.subtype === 'hook_progress')
    if (marker) {
      const stdout = JSON.stringify({
        hookSpecificOutput: { hookEventName: frame.hook_event, additionalContext: marker.marker }
      })
      return JSON.stringify({ ...frame, stdout, output: stdout, stderr: '' })
    }
  }
  if (frame?.method === 'hook/completed' && isPlainRecord(frame.params)) {
    const context = codexRun(frame.params)
    if (context && context.entries.some(entryMarker)) {
      const entries = context.entries.map((entry) => {
        const marker = entryMarker(entry)
        return marker ? { kind: 'context', text: marker.marker } : entry
      })
      return JSON.stringify({
        ...frame,
        params: { ...frame.params, run: { ...context.run, entries } }
      })
    }
  }
  return line
}
