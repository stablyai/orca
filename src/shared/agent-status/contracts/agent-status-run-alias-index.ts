import {
  parseAgentStatusProviderAlias,
  type AgentStatusProviderAlias,
  type AgentStatusRunId
} from './agent-status-run'
import {
  parseAgentStatusExecutionScope,
  type AgentStatusExecutionScope
} from './agent-status-subject'
import { isPlainRecord } from '../../validation/plain-record'
import { hasExactKeys } from './agent-status-record-keys'

const PROVIDER_ALIAS_KEY_PREFIX = 'agent-status-provider-alias-v1:'
export type AgentStatusScopedProviderAlias = AgentStatusExecutionScope & AgentStatusProviderAlias
export type AgentStatusProviderAliasKey = string

/** One provider tuple can resolve to multiple concurrently live run ids. */
export type AgentStatusRunAliasIndex = Map<AgentStatusProviderAliasKey, Set<AgentStatusRunId>>

type ProviderAliasKeyTuple = readonly [
  executionHostId: string,
  wslDistro: string | null,
  workspaceId: string,
  workspaceKind: AgentStatusExecutionScope['workspaceKind'],
  provider: AgentStatusProviderAlias['provider'],
  sessionKeyKind: AgentStatusProviderAlias['sessionKeyKind'],
  providerId: string
]

export function parseAgentStatusScopedProviderAlias(
  value: unknown
): AgentStatusScopedProviderAlias | null {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, [
      'executionHostId',
      'wslDistro',
      'workspaceId',
      'workspaceKind',
      'provider',
      'sessionKeyKind',
      'providerId'
    ])
  ) {
    return null
  }
  const scope = parseAgentStatusExecutionScope({
    executionHostId: value.executionHostId,
    wslDistro: value.wslDistro,
    workspaceId: value.workspaceId,
    workspaceKind: value.workspaceKind
  })
  const alias = parseAgentStatusProviderAlias({
    provider: value.provider,
    sessionKeyKind: value.sessionKeyKind,
    providerId: value.providerId
  })
  return scope && alias ? { ...scope, ...alias } : null
}

function providerAliasKeyTuple(alias: AgentStatusScopedProviderAlias): ProviderAliasKeyTuple {
  return [
    alias.executionHostId,
    alias.wslDistro,
    alias.workspaceId,
    alias.workspaceKind,
    alias.provider,
    alias.sessionKeyKind,
    alias.providerId
  ]
}

export function serializeAgentStatusProviderAliasKey(
  alias: AgentStatusScopedProviderAlias
): AgentStatusProviderAliasKey {
  const parsed = parseAgentStatusScopedProviderAlias(alias)
  if (!parsed) {
    throw new Error('Invalid agent status provider alias')
  }
  return `${PROVIDER_ALIAS_KEY_PREFIX}${JSON.stringify(providerAliasKeyTuple(parsed))}`
}
