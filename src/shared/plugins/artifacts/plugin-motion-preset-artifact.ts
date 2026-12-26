import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { MOTION_TARGET_IDS, type MotionTargetId } from '../../motion/motion-presets'
import {
  parseMotionEffect,
  type MotionEffect,
  type MotionEffectParseResult,
  type MotionHoverEffect,
  type MotionPressEffect,
  type MotionSwitchEffect
} from '../../motion/motion-effect-protocol'
import { sanitizePluginDisplayText, safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import type { PluginArtifactStrictness } from './plugin-theme-artifact'

export const PLUGIN_MOTION_PRESET_MAX_BYTES = 16 * 1024
export const PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT = 16

export type PluginMotionPresetEvents = {
  switch?: MotionSwitchEffect
  press?: MotionPressEffect
  hover?: MotionHoverEffect
}

export type PluginMotionPreset = {
  id: string
  title: string
  targets: MotionTargetId[]
  events: PluginMotionPresetEvents
}

export type PluginMotionArtifact = {
  presets: PluginMotionPreset[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMotionTargetId(value: unknown): value is MotionTargetId {
  return typeof value === 'string' && MOTION_TARGET_IDS.some((targetId) => targetId === value)
}

function uniqueStrings(values: readonly string[]): boolean {
  return new Set(values).size === values.length
}

function hasAnyEvent(events: PluginMotionPresetEvents): boolean {
  return events.switch !== undefined || events.press !== undefined || events.hover !== undefined
}

function strictEffectSchema<T extends MotionEffect>(
  parse: (raw: unknown) => MotionEffectParseResult<T>
): z.ZodType<T | undefined> {
  return z.unknown().transform((raw, ctx): T | undefined => {
    const parsed = parse(raw)
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', message: parsed.error })
      return z.NEVER
    }
    return parsed.value
  })
}

const strictEventsSchema = lazyZodSchema(() =>
  z
    .strictObject({
      switch: strictEffectSchema((raw) => parseMotionEffect('switch', raw, 'strict')).optional(),
      press: strictEffectSchema((raw) => parseMotionEffect('press', raw, 'strict')).optional(),
      hover: strictEffectSchema((raw) => parseMotionEffect('hover', raw, 'strict')).optional()
    })
    .refine(hasAnyEvent, 'must declare at least one of switch, press or hover')
)

const strictPresetSchema = lazyZodSchema(() =>
  z
    .strictObject({
      id: pluginIdSchema,
      title: safePluginDisplayText(z.string().min(1).max(128)),
      targets: z
        .array(z.enum(MOTION_TARGET_IDS))
        .min(1)
        .max(MOTION_TARGET_IDS.length)
        .refine(uniqueStrings, 'duplicate target'),
      events: strictEventsSchema
    })
    .transform((preset): PluginMotionPreset => ({
      id: preset.id,
      title: preset.title,
      targets: preset.targets,
      events: {
        ...(preset.events.switch !== undefined ? { switch: preset.events.switch } : {}),
        ...(preset.events.press !== undefined ? { press: preset.events.press } : {}),
        ...(preset.events.hover !== undefined ? { hover: preset.events.hover } : {})
      }
    }))
)

const strictArtifactSchema = lazyZodSchema(() =>
  z
    .strictObject({
      schemaVersion: z.literal(1),
      presets: z.array(strictPresetSchema).min(1).max(PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT)
    })
    .refine(
      (artifact) => uniqueStrings(artifact.presets.map((preset) => preset.id)),
      'duplicate preset id'
    )
)

function tolerantTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') {
    return fallback
  }
  const sanitized = sanitizePluginDisplayText(raw).trim().slice(0, 128)
  return sanitized.length > 0 ? sanitized : fallback
}

function tolerantPreset(raw: unknown): PluginMotionPreset | null {
  if (!isRecord(raw)) {
    return null
  }
  const id = pluginIdSchema.safeParse(raw.id)
  if (!id.success) {
    return null
  }
  const targets = [
    ...new Set((Array.isArray(raw.targets) ? raw.targets : []).filter(isMotionTargetId))
  ]
  if (targets.length === 0) {
    return null
  }
  if (!isRecord(raw.events)) {
    return null
  }
  const events: PluginMotionPresetEvents = {}
  if ('switch' in raw.events) {
    const parsed = parseMotionEffect('switch', raw.events.switch, 'tolerant')
    if (parsed.ok) {
      events.switch = parsed.value
    }
  }
  if ('press' in raw.events) {
    const parsed = parseMotionEffect('press', raw.events.press, 'tolerant')
    if (parsed.ok) {
      events.press = parsed.value
    }
  }
  if ('hover' in raw.events) {
    const parsed = parseMotionEffect('hover', raw.events.hover, 'tolerant')
    if (parsed.ok) {
      events.hover = parsed.value
    }
  }
  if (!hasAnyEvent(events)) {
    return null
  }
  return {
    id: id.data,
    title: tolerantTitle(raw.title, id.data),
    targets,
    events
  }
}

function parseTolerantArtifact(json: unknown): PluginMotionArtifact {
  if (!isRecord(json)) {
    throw new Error('motion preset artifact must be a JSON object')
  }
  if (json.schemaVersion !== undefined && json.schemaVersion !== 1) {
    // Why skip: a newer format belongs to a newer Orca; it must not fail the plugin's other content.
    return { presets: [] }
  }
  if (!Array.isArray(json.presets)) {
    throw new Error('"presets" must be an array')
  }
  const presets: PluginMotionPreset[] = []
  const seen = new Set<string>()
  for (const raw of json.presets.slice(0, PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT)) {
    const preset = tolerantPreset(raw)
    if (!preset || seen.has(preset.id)) {
      continue
    }
    seen.add(preset.id)
    presets.push(preset)
  }
  return { presets }
}

/** Parses a declarative motion preset file. `strict` refuses unknown fields for `validate:plugin`;
 *  `tolerant` skips unknown targets/fields so a newer artifact never fails an older Orca. */
export function parsePluginMotionArtifact(
  raw: string,
  strictness: PluginArtifactStrictness = 'tolerant'
): PluginMotionArtifact {
  const json: unknown = JSON.parse(raw)
  if (strictness === 'tolerant') {
    return parseTolerantArtifact(json)
  }
  return { presets: strictArtifactSchema.parse(json).presets }
}

const REGISTRATION_ID_MAX_LENGTH = 201
const REGISTRATION_PLUGIN_KEY_MAX_LENGTH = 129
const REGISTRATION_LABEL_MAX_LENGTH = 128
const REGISTRATION_PLUGIN_NAME_MAX_LENGTH = 256
const PLUGIN_ID_PART = '[a-z0-9]+(?:-[a-z0-9]+)*'
const REGISTRATION_PLUGIN_KEY_RE = new RegExp(`^${PLUGIN_ID_PART}\\.${PLUGIN_ID_PART}$`)
const REGISTRATION_ID_RE = new RegExp(
  `^plugin:(${PLUGIN_ID_PART})\\.(${PLUGIN_ID_PART})/(${PLUGIN_ID_PART})$`
)

function isRegistrationPluginKey(value: string): boolean {
  if (
    value.length > REGISTRATION_PLUGIN_KEY_MAX_LENGTH ||
    !REGISTRATION_PLUGIN_KEY_RE.test(value)
  ) {
    return false
  }
  return value.split('.').every((part) => part.length <= 64)
}

function isRegistrationId(value: string): boolean {
  const match = REGISTRATION_ID_RE.exec(value)
  return (
    match !== null &&
    value.length <= REGISTRATION_ID_MAX_LENGTH &&
    [match[1], match[2], match[3]].every((part) => part.length <= 64)
  )
}

function registrationDisplayText(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine(
      (value) => sanitizePluginDisplayText(value) === value,
      'must be one line without control or bidirectional characters'
    )
}

const pluginMotionPresetRegistrationSchema = lazyZodSchema(() =>
  z
    .object({
      id: z
        .templateLiteral(['plugin:', z.string()])
        .refine(isRegistrationId, 'must be plugin:<publisher>.<id>/<preset id>'),
      pluginKey: z
        .string()
        .min(3)
        .max(REGISTRATION_PLUGIN_KEY_MAX_LENGTH)
        .refine(isRegistrationPluginKey, 'must be <publisher>.<id> in kebab-case'),
      pluginName: registrationDisplayText(REGISTRATION_PLUGIN_NAME_MAX_LENGTH),
      label: registrationDisplayText(REGISTRATION_LABEL_MAX_LENGTH),
      revision: z.string().max(128),
      targets: z
        .array(z.enum(MOTION_TARGET_IDS))
        .min(1)
        .max(MOTION_TARGET_IDS.length)
        .refine(uniqueStrings, 'duplicate target'),
      events: strictEventsSchema
    })
    .refine((registration) => registration.id.startsWith(`plugin:${registration.pluginKey}/`), {
      message: 'id must start with plugin:<pluginKey>/',
      path: ['id']
    })
)

export type PluginMotionPresetRegistration = z.infer<typeof pluginMotionPresetRegistrationSchema>

export function isPluginMotionPresetRegistration(
  value: unknown
): value is PluginMotionPresetRegistration {
  return pluginMotionPresetRegistrationSchema.safeParse(value).success
}
