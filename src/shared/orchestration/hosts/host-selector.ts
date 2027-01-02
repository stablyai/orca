import { HOST_CLASSES, type HostClass, type RegisteredHost } from './host-registry-contract'

/** One `--on` term: `any`, a host by name, or a key=value condition. */
export type HostCondition =
  | { kind: 'pool'; value: string }
  | { kind: 'os'; value: string }
  | { kind: 'class'; value: HostClass }
  | { kind: 'label'; key: string; value: string }

/** `--on <host>` names one host; anything else is a selector the registry resolves. */
export type HostSelector =
  | { kind: 'host'; name: string }
  | { kind: 'any' }
  | { kind: 'match'; conditions: HostCondition[] }

export class HostSelectorError extends Error {}

const OS_ALIASES: Readonly<Record<string, string>> = {
  mac: 'darwin',
  macos: 'darwin',
  osx: 'darwin',
  windows: 'win32',
  win: 'win32'
}

function normalizeOs(value: string): string {
  const lower = value.toLowerCase()
  return OS_ALIASES[lower] ?? lower
}

function parseCondition(term: string): HostCondition {
  const eq = term.indexOf('=')
  const key = term.slice(0, eq)
  const value = term.slice(eq + 1)
  if (!value) {
    throw new HostSelectorError(`"${term}" has no value.`)
  }
  if (key === 'pool') {
    return { kind: 'pool', value }
  }
  if (key === 'os') {
    return { kind: 'os', value: normalizeOs(value) }
  }
  if (key === 'class') {
    const hostClass = HOST_CLASSES.find((c) => c === value)
    if (!hostClass) {
      throw new HostSelectorError(`class must be one of ${HOST_CLASSES.join(', ')}.`)
    }
    return { kind: 'class', value: hostClass }
  }
  if (key === 'label') {
    const inner = value.indexOf('=')
    if (inner <= 0 || inner === value.length - 1) {
      throw new HostSelectorError(`label needs key=value, as in label=gpu=yes.`)
    }
    return { kind: 'label', key: value.slice(0, inner), value: value.slice(inner + 1) }
  }
  throw new HostSelectorError(`Unknown selector "${key}": use pool=, os=, class= or label=k=v.`)
}

/** `any`, `pool=home`, `os=linux,class=server`, `label=gpu=yes`, or a bare host name. */
export function parseHostSelector(on: string): HostSelector {
  const text = on.trim()
  if (text === 'any') {
    return { kind: 'any' }
  }
  if (!text.includes('=')) {
    return { kind: 'host', name: text }
  }
  const terms = text.split(',').map((term) => term.trim())
  if (terms.some((term) => !term.includes('='))) {
    throw new HostSelectorError(`Every term of "${text}" must be key=value.`)
  }
  return { kind: 'match', conditions: terms.map(parseCondition) }
}

function matchesCondition(host: RegisteredHost, condition: HostCondition): boolean {
  switch (condition.kind) {
    case 'pool':
      return host.labels.pool === condition.value
    case 'os': {
      const os = host.labels.os ?? host.facts?.os
      return os !== undefined && os !== null && normalizeOs(os) === condition.value
    }
    case 'class':
      return host.hostClass === condition.value
    case 'label':
      return host.labels[condition.key] === condition.value
  }
}

/** Whether a host is one the selector asks for; `any` and a matching name always are. */
export function hostMatchesSelector(host: RegisteredHost, selector: HostSelector): boolean {
  switch (selector.kind) {
    case 'any':
      return true
    case 'host':
      return host.name === selector.name || host.environmentId === selector.name
    case 'match':
      return selector.conditions.every((condition) => matchesCondition(host, condition))
  }
}

export function formatHostSelector(selector: HostSelector): string {
  switch (selector.kind) {
    case 'any':
      return 'any'
    case 'host':
      return selector.name
    case 'match':
      return selector.conditions
        .map((c) => (c.kind === 'label' ? `label=${c.key}=${c.value}` : `${c.kind}=${c.value}`))
        .join(',')
  }
}
