import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isPluginJsonObject } from '../manifest/plugin-json-object'
import { stripHiddenPromptCharacters } from '../../text/prompt-hidden-characters'
import { EDITOR_METHODS, FRAME_EVENTS } from './plugin-frame-bridge'
import { pluginError, type PluginError } from './plugin-protocol'

/**
 * The document channel of a custom editor frame, on the shared envelope. The frame only ever sees
 * the document's text, or its bytes for a binary editor: Orca keeps the buffer, dirty state, saving
 * and the file's location, so the plugin never learns a path or touches a file system.
 */

/** Why this cap: it bounds one structured-clone edit while fitting image-heavy scenes and
 *  workbooks. It applies to text and to bytes, in both directions. */
export const CUSTOM_EDITOR_DOCUMENT_MAX_BYTES = 64 * 1024 * 1024
/** Past this the tab says the editor may take a moment to load or save. */
export const CUSTOM_EDITOR_LARGE_DOCUMENT_BYTES = 16 * 1024 * 1024
/** Edits are full-text, so a debounced editor needs only a few per second. */
export const CUSTOM_EDITOR_EDIT_RATE_LIMIT = { maxMessages: 60, perMs: 10_000 }
/** How long a save waits for the frame to post an edit still in its debounce window. */
export const CUSTOM_EDITOR_FLUSH_TIMEOUT_MS = 1_000

export const CUSTOM_EDITOR_SELECTION_ID_MAX_LENGTH = 128
export const CUSTOM_EDITOR_SELECTION_LABEL_MAX_LENGTH = 120
export const CUSTOM_EDITOR_SELECTION_DETAILS_MAX_LENGTH = 2_000
export const CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES = 2_048
export const CUSTOM_EDITOR_SELECTION_MAX_BYTES = 4_096
/** Bounds selection churn so a noisy editor cannot flood host renders. */
export const CUSTOM_EDITOR_SELECTION_RATE_LIMIT = { maxMessages: 30, perMs: 10_000 }

/** A selected part of a custom editor's document, reported by `orca.document.setSelection`. */
export type CustomEditorSelection = {
  id: string
  label: string
  details?: string
}

export type CustomEditorSelectionParseResult =
  | { valid: true; selection: CustomEditorSelection | null }
  | { valid: false }

/** `bytes` is an ArrayBuffer, never base64; an edit replaces the whole document. */
export type CustomEditorContent =
  | { kind: 'text'; text: string }
  | { kind: 'bytes'; bytes: ArrayBuffer }

/** Payload of the `editor.document` event: `window.orca.document.get()` in the frame. */
export type CustomEditorDocument = {
  /** Rises each time Orca sends a document; an edit names the version it was made against. */
  version: number
  readOnly: boolean
  content: CustomEditorContent
  /** Bytes documents: the manifest suffix that matched, e.g. `xlsx`; never a path or file name. */
  fileType?: string
  /** Sent only to a session that merges: the file changed on disk while the tab held unsaved
   *  edits. `content` is the new disk text and `ancestor` the disk text those edits started from. */
  ancestor?: CustomEditorContent
}

const customEditorEditSchema = lazyZodSchema(() =>
  z.strictObject({
    // Why required: an edit that names no version could silently overwrite an outside change.
    baseVersion: z.number().int().nonnegative(),
    content: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('text'), text: z.string() }),
      z.strictObject({ kind: z.literal('bytes'), bytes: z.instanceof(ArrayBuffer) })
    ])
  })
)

export type CustomEditorEdit = z.infer<typeof customEditorEditSchema>

export function readCustomEditorEdit(params: unknown): CustomEditorEdit | null {
  const parsed = customEditorEditSchema.safeParse(params)
  return parsed.success ? parsed.data : null
}

/** Whether a frame message claims to be an edit, read before it is admitted. */
export function isCustomEditorEditAttempt(data: unknown): boolean {
  return isPluginJsonObject(data) && data.kind === 'req' && data.method === EDITOR_METHODS.applyEdit
}

export const CUSTOM_EDITOR_CONFLICT: PluginError = pluginError(
  'conflict',
  'The file changed outside this editor; edit the latest document.'
)

export const CUSTOM_EDITOR_TOO_LARGE: PluginError = pluginError(
  'too_large',
  'The edit is larger than Orca accepts; the file keeps its last accepted edit.'
)

export type CustomEditorKeyChord = {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

function shortString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64
}

export function readCustomEditorKeyChord(payload: unknown): CustomEditorKeyChord | null {
  if (!isPluginJsonObject(payload) || !shortString(payload.key) || !shortString(payload.code)) {
    return null
  }
  return {
    key: payload.key,
    code: payload.code,
    metaKey: payload.metaKey === true,
    ctrlKey: payload.ctrlKey === true,
    altKey: payload.altKey === true,
    shiftKey: payload.shiftKey === true
  }
}

const SELECTION_ALLOWED_KEYS = new Set(['id', 'label', 'details'])
const selectionTextEncoder = new TextEncoder()

/** Whether a frame message claims to be a selection change, read before it is admitted. */
export function isCustomEditorSelectionEvent(data: unknown): boolean {
  return (
    isPluginJsonObject(data) &&
    data.kind === 'evt' &&
    data.event === FRAME_EVENTS.editorSelectionChanged
  )
}

export function readCustomEditorSelection(payload: unknown): CustomEditorSelectionParseResult {
  if (payload === null) {
    return { valid: true, selection: null }
  }
  if (!isPluginJsonObject(payload)) {
    return { valid: false }
  }
  for (const key of Object.keys(payload)) {
    if (!SELECTION_ALLOWED_KEYS.has(key)) {
      return { valid: false }
    }
  }
  if (
    typeof payload.id !== 'string' ||
    typeof payload.label !== 'string' ||
    payload.id.length > CUSTOM_EDITOR_SELECTION_ID_MAX_LENGTH ||
    payload.label.length > CUSTOM_EDITOR_SELECTION_LABEL_MAX_LENGTH
  ) {
    return { valid: false }
  }
  const id = payload.id.trim()
  const label = payload.label.trim()
  const visibleLabel = stripHiddenPromptCharacters(label).text.replace(/\s+/g, ' ').trim()
  if (id.length === 0 || visibleLabel.length === 0) {
    return { valid: false }
  }
  if (payload.details !== undefined) {
    if (
      typeof payload.details !== 'string' ||
      payload.details.length > CUSTOM_EDITOR_SELECTION_DETAILS_MAX_LENGTH ||
      selectionTextEncoder.encode(payload.details).byteLength >
        CUSTOM_EDITOR_SELECTION_DETAILS_MAX_BYTES
    ) {
      return { valid: false }
    }
    const details = payload.details.trim()
    return { valid: true, selection: details.length > 0 ? { id, label, details } : { id, label } }
  }
  return { valid: true, selection: { id, label } }
}

export const customEditorPromptOutcomeSchema = lazyZodSchema(() => {
  const base = { action: z.enum(['send', 'add_to_chat']), target: z.enum(['existing', 'new']) }
  return z.discriminatedUnion('result', [
    z.object({ ...base, result: z.literal('success') }).strict(),
    z
      .object({
        ...base,
        result: z.literal('failed'),
        failure_reason: z.enum([
          'target_unavailable',
          'delivery_rejected',
          'empty',
          'no-active-terminal',
          'no-agent',
          'permission',
          'approval-unseen',
          'host-update-required',
          'status-unavailable',
          'not-ready',
          'not-writable',
          'partial-submit-failed',
          'unconfirmed'
        ])
      })
      .strict()
  ])
})

export function sameCustomEditorSelection(
  a: CustomEditorSelection | null,
  b: CustomEditorSelection | null
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return a.id === b.id && a.label === b.label && a.details === b.details
}
