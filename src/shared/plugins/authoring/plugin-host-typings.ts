import { PLUGIN_EVENT_PAYLOAD_SCHEMAS, PLUGIN_EVENT_SUMMARIES } from '../events/plugin-events'
import { PLUGIN_HOOK_NAMES } from '../contributions/plugin-hook-contribution'
import { PLUGIN_HOOK_SPECS } from '../events/plugin-hook-payloads'
import { PLUGIN_ERROR_CODES, type PluginSurface } from '../frames/plugin-protocol'
import { PLUGIN_EVENT_NAMES } from '../manifest/plugin-manifest'
import { PLUGIN_HOST_API_MAJOR } from '../workers/plugin-host-api-major'
import {
  PLUGIN_HOST_API,
  PLUGIN_HOST_API_MINOR,
  PLUGIN_STABLE_HOST_METHOD_NAMES,
  pluginHostMethodsFor,
  type PluginHostMethodName,
  type PluginHostMethodSpec
} from '../workers/plugin-host-api'
import { zodTypeText, type SchemaTypeTextOptions } from '../workers/plugin-schema-type-text'

/** Checked-in output of `pnpm generate:plugin-author-typings`; `orca plugin types` copies it. */
export const PLUGIN_HOST_TYPINGS_FILE = 'resources/plugins/types/orca-host.d.ts'

/** Names the d.ts must declare beside the generated members, since JSON Schema cannot spell them. */
export const HOST_TYPE_TEXT: SchemaTypeTextOptions = {
  json: 'JsonValue',
  emptyObject: 'Record<string, never>'
}

const version = (minor: number): string => `${PLUGIN_HOST_API_MAJOR}.${minor}`
const union = (values: readonly string[]): string =>
  values.map((value) => JSON.stringify(value)).join(' | ')

function docComment(indent: string, text: string): string {
  return `${indent}/** ${text.replaceAll('*/', '*\\/')} */\n`
}

function hostMethodForTyping(
  name: PluginHostMethodName,
  surface?: PluginSurface
): PluginHostMethodSpec {
  if (name !== 'agents.list' || surface === undefined || surface === 'worker') {
    return PLUGIN_HOST_API[name]
  }
  // Frames may list agents, but only workers can request or receive queue addresses.
  const spec = PLUGIN_HOST_API[name]
  return {
    ...spec,
    params: spec.params.unwrap().omit({ includeQueueIds: true }).optional(),
    result: spec.result.extend({
      agents: spec.result.shape.agents.element.omit({ orcaSessionId: true }).array()
    })
  }
}

/**
 * Members of a `HostMethods` type literal, one per host method:
 * `{ params; result; surfaces }`, with `params` including `undefined` when it may be omitted.
 * The one generator for host-method types: `orca/host` uses every method, and the components
 * `orca` module (plugin-declarative-host-typings.ts) embeds a surface's methods.
 */
export function renderPluginHostMethodMembers(
  indent = '',
  options: {
    surface?: PluginSurface
    /** One line per method, without `surfaces`: for a module already scoped to one surface. */
    compact?: boolean
  } = {}
): string {
  const names =
    options.surface === undefined
      ? PLUGIN_STABLE_HOST_METHOD_NAMES
      : pluginHostMethodsFor(options.surface)
  return names
    .map((name) => {
      const spec = hostMethodForTyping(name, options.surface)
      const params = zodTypeText(spec.params, 'input', HOST_TYPE_TEXT)
      const optional = spec.params.safeParse(undefined).success
      const paramsText = `${params}${optional ? ' | undefined' : ''}`
      const result = zodTypeText(spec.result, 'output', HOST_TYPE_TEXT)
      if (options.compact) {
        return `${docComment(indent, spec.summary)}${indent}${JSON.stringify(name)}: { params: ${paramsText}; result: ${result} }\n`
      }
      const frames =
        spec.framesSince === undefined ? '' : ` (panels and editors: ${version(spec.framesSince)})`
      const addedParams = Object.entries(spec.paramsSince ?? {})
        .map(([param, minor]) => `; \`${param}\` since ${version(minor)}`)
        .join('')
      const since = `Since host API ${version(spec.since)}${frames}${addedParams}.`
      const deprecated =
        spec.deprecatedSince === undefined
          ? ''
          : ` @deprecated since ${version(spec.deprecatedSince)}.`
      return [
        docComment(indent, `${spec.summary} ${since}${deprecated}`),
        `${indent}${JSON.stringify(name)}: {\n`,
        `${indent}  params: ${paramsText}\n`,
        `${indent}  result: ${result}\n`,
        `${indent}  surfaces: ${union(spec.surfaces)}\n`,
        `${indent}}\n`
      ].join('')
    })
    .join('')
}

/** Members of a `PluginEvents` type literal: event name → payload a worker handler receives. */
export function renderPluginEventPayloadMembers(
  indent = '',
  names: readonly (typeof PLUGIN_EVENT_NAMES)[number][] = PLUGIN_EVENT_NAMES
): string {
  return names
    .map((name) => {
      const payload = zodTypeText(PLUGIN_EVENT_PAYLOAD_SCHEMAS[name], 'output', HOST_TYPE_TEXT)
      return `${docComment(indent, PLUGIN_EVENT_SUMMARIES[name])}${indent}${JSON.stringify(name)}: ${payload}\n`
    })
    .join('')
}

/** Members of a `PluginHooks` type literal: hook name → the event a handler gets and what it
 *  may return to stop the chain (`never` for observe-only hooks). */
export function renderPluginHookMembers(indent = ''): string {
  return PLUGIN_HOOK_NAMES.map((name) => {
    const spec = PLUGIN_HOOK_SPECS[name]
    const event = zodTypeText(spec.payload, 'output', HOST_TYPE_TEXT)
    const result =
      spec.result === null ? 'never' : zodTypeText(spec.result, 'input', HOST_TYPE_TEXT)
    return `${docComment(indent, spec.summary)}${indent}${JSON.stringify(name)}: { event: ${event}; result: ${result} }\n`
  }).join('')
}

/** `declare module 'orca/host'`: the host API, errors and event payloads every surface shares. */
export function renderPluginHostTypings(): string {
  return `// Generated by \`pnpm generate:plugin-author-typings\` from src/shared/plugins. Do not edit.
// Host API ${version(PLUGIN_HOST_API_MINOR)} types shared by frames (\`window.orca\`) and workers (\`activate(orca)\`).

declare module 'orca/host' {
  import type { HostMethods as PanelHostMethods } from 'orca'

  // Why from 'orca': authors declare \`PluginRequests\` and \`PluginPanelEvents\` there once, and
  // workers, frames and components panels all read the same contract.
  export type {
    DataChange,
    PluginBridgeApi,
    PluginPanelEvents,
    PluginRequestArgs,
    PluginRequestInput,
    PluginRequestOptions,
    PluginRequestOutput,
    PluginRequests,
    SecretsApi,
    SettingsApi,
    StorageApi,
    Undeclared
  } from 'orca'
  export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
  export type Disposable = { dispose(): void }
  /** \`orca.api\`: check \`minor\` (or \`host.has\`) before calling a method newer than your oldest Orca. */
  export type HostApiVersion = { readonly major: number; readonly minor: number }
  /** Open set: treat a code you do not know as \`action_failed\`. */
  export type HostErrorCode = ${union(PLUGIN_ERROR_CODES)}
  /** What a failed call rejects with; \`retryAfterMs\` is set for \`rate_limited\`. */
  export type HostCallError = Error & {
    code: HostErrorCode
    retryable: boolean
    retryAfterMs?: number
  }
  export type HostCallOptions = { signal?: AbortSignal }
  export type HostSurface = 'worker' | 'panel' | 'editor'

  export type HostMethods = {
${renderPluginHostMethodMembers('    ')}  }
  export type HostMethodName = keyof HostMethods
  /** Methods a surface may call; any other gets \`not_permitted\`. */
  export type HostMethodFor<S extends HostSurface> = {
    [M in HostMethodName]: S extends HostMethods[M]['surfaces'] ? M : never
  }[HostMethodName]
  type SurfaceMethod<M extends HostMethodName, S extends HostSurface> = S extends 'worker'
    ? HostMethods[M]
    : M extends keyof PanelHostMethods ? PanelHostMethods[M] : HostMethods[M]
  export type HostParams<M extends HostMethodName, S extends HostSurface = 'worker'> = SurfaceMethod<M, S>['params']
  export type HostResult<M extends HostMethodName, S extends HostSurface = 'worker'> = SurfaceMethod<M, S>['result']
  export type HostCallArgs<M extends HostMethodName, S extends HostSurface = 'worker'> = undefined extends HostParams<M, S>
    ? [params?: HostParams<M, S>, options?: HostCallOptions]
    : [params: HostParams<M, S>, options?: HostCallOptions]
  export type HostApi<S extends HostSurface> = {
    /** Rejects with a {@link HostCallError}. */
    call<M extends HostMethodFor<S>>(method: M, ...args: HostCallArgs<M, S>): Promise<HostResult<M, S>>
    /** Synchronous: whether this Orca offers \`method\` on this surface. */
    has(method: string): boolean
  }

  /** Worker \`orca.events.on(event, handler)\` payloads. */
  export type PluginEvents = {
${renderPluginEventPayloadMembers('    ')}  }
  export type PluginEventName = keyof PluginEvents

  /** Worker \`orca.hooks.on(hook, handler)\`: the event each hook carries and its stop result. */
  export type PluginHooks = {
${renderPluginHookMembers('    ')}  }
  export type PluginHookName = keyof PluginHooks
}
`
}
