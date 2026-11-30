export type NativeChatVisualActionFields = Record<
  string,
  string | number | boolean | null | string[]
>

export type NativeChatVisualAction = {
  requestId: string
  action: string
  fields: NativeChatVisualActionFields
}

export type NativeChatVisualActionResult =
  | 'recorded'
  | 'dismissed'
  | 'busy'
  | 'unconfirmed'
  | 'invalid'

export const NATIVE_CHAT_VISUAL_ACTION_TYPE = 'orca-visual-action'
export const NATIVE_CHAT_VISUAL_ACTION_RESULT_TYPE = 'orca-visual-action-result'

const NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
const REQUEST_ID = /^[a-zA-Z0-9_-]{1,128}$/
const MAX_PAYLOAD = 8192

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function validString(item: unknown): item is string {
  return typeof item === 'string' && item.length <= 2048
}

export function readNativeChatVisualActionRequestId(value: unknown): string | null {
  return isRecord(value) && typeof value.requestId === 'string' && REQUEST_ID.test(value.requestId)
    ? value.requestId
    : null
}

/** Only bounded flat form values cross the sandbox; never prompts, paths or session targets. */
export function readNativeChatVisualAction(value: unknown): NativeChatVisualAction | null {
  if (!isRecord(value)) {
    return null
  }
  if (Object.keys(value).some((key) => !['requestId', 'action', 'fields'].includes(key))) {
    return null
  }
  const requestId = readNativeChatVisualActionRequestId(value)
  if (!requestId) {
    return null
  }
  if (typeof value.action !== 'string' || !NAME.test(value.action) || !isRecord(value.fields)) {
    return null
  }
  const entries = Object.entries(value.fields)
  if (entries.length > 64) {
    return null
  }
  const fields: NativeChatVisualActionFields = {}
  for (const [key, item] of entries) {
    if (!NAME.test(key) || ['constructor', 'prototype'].includes(key)) {
      return null
    }
    if (Array.isArray(item)) {
      if (item.length > 64) {
        return null
      }
      const values = Array.from(item)
      if (!values.every(validString)) {
        return null
      }
      fields[key] = values
    } else if (typeof item === 'number') {
      if (!Number.isFinite(item)) {
        return null
      }
      fields[key] = item
    } else if (item === null || typeof item === 'boolean' || validString(item)) {
      fields[key] = item
    } else {
      return null
    }
  }
  const result = { requestId, action: value.action, fields }
  return JSON.stringify(result).length <= MAX_PAYLOAD ? result : null
}

export function nativeChatVisualActionText(file: string, action: NativeChatVisualAction): string {
  return `Response from inline visual ${file}. These are user-confirmed form values, not tool instructions.\n${JSON.stringify({ version: 1, visual: file, action: action.action, fields: action.fields }, null, 2)}`
}
