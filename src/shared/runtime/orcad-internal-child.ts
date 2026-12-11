import { basename } from 'node:path'

export const ORCA_INTERNAL_CHILD_FLAG = '--orca-internal-child'

export const ORCA_INTERNAL_CHILD_NAMES = [
  'cli',
  'daemon-entry',
  'daemon-relay-entry',
  'session-scanner-service-entry',
  'computer-sidecar',
  'backend-entry',
  'utility-worker-host-entry',
  'plugin-host-entry',
  'browser-extension-native-host-supervisor-entry',
  'run-script',
  'stdio-bridge',
  'read-readiness-pid',
  'owner-admission'
] as const

export type OrcaInternalChildName = (typeof ORCA_INTERNAL_CHILD_NAMES)[number]

const INTERNAL_CHILD_NAME_SET: ReadonlySet<string> = new Set(ORCA_INTERNAL_CHILD_NAMES)

const ENTRY_FILENAME_TO_CHILD_NAME: Readonly<Record<string, OrcaInternalChildName>> = {
  'cli-entry.js': 'cli',
  'cli-entry.cjs': 'cli',
  'cli-entry.ts': 'cli',
  'daemon-entry.js': 'daemon-entry',
  'daemon-entry.cjs': 'daemon-entry',
  'daemon-entry.ts': 'daemon-entry',
  'daemon-relay-entry.js': 'daemon-relay-entry',
  'daemon-relay-entry.cjs': 'daemon-relay-entry',
  'daemon-relay-entry.ts': 'daemon-relay-entry',
  'session-scanner-service-entry.js': 'session-scanner-service-entry',
  'session-scanner-service-entry.cjs': 'session-scanner-service-entry',
  'session-scanner-service-entry.ts': 'session-scanner-service-entry',
  'computer-sidecar.js': 'computer-sidecar',
  'computer-sidecar.cjs': 'computer-sidecar',
  'computer-sidecar.ts': 'computer-sidecar',
  'utility-worker-host-entry.js': 'utility-worker-host-entry',
  'utility-worker-host-entry.cjs': 'utility-worker-host-entry',
  'utility-worker-host-entry.ts': 'utility-worker-host-entry',
  'plugin-host-entry.js': 'plugin-host-entry',
  'plugin-host-entry.cjs': 'plugin-host-entry',
  'plugin-host-entry.ts': 'plugin-host-entry',
  'browser-extension-native-host-supervisor-entry.js':
    'browser-extension-native-host-supervisor-entry',
  'browser-extension-native-host-supervisor-entry.cjs':
    'browser-extension-native-host-supervisor-entry',
  'browser-extension-native-host-supervisor-entry.ts':
    'browser-extension-native-host-supervisor-entry'
}

export function isOrcaInternalChildName(value: string): value is OrcaInternalChildName {
  return INTERNAL_CHILD_NAME_SET.has(value)
}

export function resolveOrcaInternalChildName(
  entryPathOrName: string
): OrcaInternalChildName | null {
  if (isOrcaInternalChildName(entryPathOrName)) {
    return entryPathOrName
  }
  return ENTRY_FILENAME_TO_CHILD_NAME[basename(entryPathOrName)] ?? null
}

export function buildOrcaInternalChildArgs(
  childName: OrcaInternalChildName,
  args: readonly string[] = []
): string[] {
  return [ORCA_INTERNAL_CHILD_FLAG, childName, ...args]
}
