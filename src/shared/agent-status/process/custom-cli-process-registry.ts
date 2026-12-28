import {
  customCliDetectCommand,
  customCliExpectedProcess,
  normalizeCustomCliAgents,
  type CustomCliAgentConfig
} from '../../agent-launch/custom-cli-agents'
import { syncCustomCliAgentLabels } from '../presentation/custom-agent-label-registry'

const PROCESS_EXT_RE = /\.(?:exe|cmd|bat|ps1)$/i
const RESERVED_SHELL_PROCESS_NAMES = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'cmd',
  'pwsh',
  'powershell',
  'wsl',
  'wslhost',
  'conhost'
])

let configs: readonly CustomCliAgentConfig[] = []
let byId = new Map<string, CustomCliAgentConfig>()
let byProcess = new Map<string, string>()
let lastSignature = '[]'

function normalizeProcessToken(value: string | undefined): string {
  if (!value) {
    return ''
  }
  const trimmed = value.trim().replace(/^["']|["']$/g, '')
  const basename = trimmed.split(/[\\/]/).pop() ?? trimmed
  return basename.toLowerCase().replace(PROCESS_EXT_RE, '')
}

export function syncCustomCliProcessConfigs(
  raw: readonly CustomCliAgentConfig[] | undefined
): boolean {
  const normalized = normalizeCustomCliAgents(raw ?? [])
  const nextSignature = JSON.stringify(normalized)
  if (nextSignature === lastSignature) {
    return false
  }
  const nextById = new Map<string, CustomCliAgentConfig>()
  const nextByProcess = new Map<string, string>()
  for (const entry of normalized) {
    nextById.set(entry.id, entry)
    const candidates = entry.expectedProcess?.trim()
      ? [customCliExpectedProcess(entry)]
      : [normalizeProcessToken(customCliDetectCommand(entry)), normalizeProcessToken(entry.command)]
    for (const candidate of candidates) {
      if (
        candidate &&
        !RESERVED_SHELL_PROCESS_NAMES.has(candidate) &&
        !nextByProcess.has(candidate)
      ) {
        nextByProcess.set(candidate, entry.id)
      }
    }
  }
  configs = normalized
  byId = nextById
  byProcess = nextByProcess
  lastSignature = nextSignature
  syncCustomCliAgentLabels(normalized)
  return true
}

export function getCustomCliAgentConfigs(): readonly CustomCliAgentConfig[] {
  return configs
}

export function getCustomCliAgentConfig(id: string): CustomCliAgentConfig | null {
  return byId.get(id) ?? null
}

export function isCustomCliAgentId(id: string): boolean {
  return byId.has(id)
}

export function recognizeCustomCliProcess(normalizedProcess: string): string | null {
  return byProcess.get(normalizedProcess) ?? null
}
