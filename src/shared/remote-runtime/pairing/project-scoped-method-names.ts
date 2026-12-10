import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import {
  FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY,
  FILE_READ_DIR_PAGED_RUNTIME_CAPABILITY
} from '../../file-access/files-runtime-capabilities'
import {
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY
} from '../../file-write/file-write-disk-precondition'
import {
  DEVICE_KEY_RUNTIME_CAPABILITIES,
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY
} from './device-key-capability'
import { PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITIES } from './ticket-exchange-capability'

/** Every method a connection limited to shared projects may call (runtime-project-access.ts); the
 *  host refuses anything else, and its rule for each lives in project-scoped-methods.ts. Clients read
 *  it to leave unavailable features out instead of meeting a refusal. */
export const PROJECT_SCOPED_METHOD_NAMES = [
  'status.get',
  'host.platform',
  'runtime.clientCapabilities.update',
  'pairing.registerDeviceKey',
  'pairing.exchangeTicket',
  'host.declareAccount',
  'repo.list',
  'repo.show',
  'worktree.list',
  'worktree.detectedList',
  'worktree.show',
  'git.status',
  'git.diff',
  'git.branchDiff',
  'git.commitDiff',
  'git.blame',
  'git.history',
  'git.localBranches',
  'git.refs',
  'git.branchCompare',
  'git.commitCompare',
  'git.conflictOperation',
  'git.mutationInFlight',
  'git.checkIgnored',
  'files.readDir',
  'files.read',
  'files.readChunk',
  'files.readPreview',
  'files.stat',
  'files.pathsExist',
  'files.search',
  'files.searchPaths',
  'files.listAll',
  'files.listMarkdownDocuments',
  'files.watch',
  'files.unwatch',
  'files.write',
  'files.writeIfUnchanged',
  'files.createFile',
  'files.createDir',
  'files.createDirNoClobber',
  'files.delete',
  'files.rename',
  'runtime.clientEvents.subscribe',
  'runtime.clientEvents.unsubscribe',
  'workspaceCleanup.reportUnsavedEditors'
] as const

export type ProjectScopedMethodName = (typeof PROJECT_SCOPED_METHOD_NAMES)[number]

const OFFERED: ReadonlySet<string> = new Set(PROJECT_SCOPED_METHOD_NAMES)

export function isProjectScopedMethod(method: string): method is ProjectScopedMethodName {
  return OFFERED.has(method)
}

/** The shared repo ids when `status` is a limited connection's, else null (full access, or unknown). */
export function sharedRepoIdsOfStatus(
  status: Pick<RuntimeStatus, 'sharedRepoIds'> | null | undefined
): readonly string[] | null {
  return Array.isArray(status?.sharedRepoIds) ? status.sharedRepoIds : null
}

/** False only when `status` proves a limited connection that is not offered `method`. */
export function statusOffersMethod(
  status: Pick<RuntimeStatus, 'sharedRepoIds'> | null | undefined,
  method: string
): boolean {
  return sharedRepoIdsOfStatus(status) === null || isProjectScopedMethod(method)
}

/** The capabilities a limited connection is told of: features of the methods it is offered, which
 *  clients check before saving, paging a folder or trading the link's token for their own. */
export const PROJECT_SCOPED_RUNTIME_CAPABILITIES: ReadonlySet<string> = new Set([
  'files.pathsExist',
  FILE_READ_DIR_PAGED_RUNTIME_CAPABILITY,
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY,
  FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY,
  // Why: unadvertised, a current client keeps the link's shared token and legacy framing for good.
  ...DEVICE_KEY_RUNTIME_CAPABILITIES,
  ...PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITIES,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY,
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY
])

const METHOD_DENIAL_SUFFIX = 'is not available to a connection limited to shared projects.'

/** Why a limited connection was refused a method it is never offered (code `forbidden`). */
export function projectScopedMethodDenial(method: string): string {
  return `Method '${method}' ${METHOD_DENIAL_SUFFIX}`
}

/** Why a limited connection was refused an offered method naming something not shared with it. */
export const PROJECT_SCOPE_DENIAL = 'This connection can only reach the projects shared with it.'

export function isProjectScopeDenial(message: string): boolean {
  return message === PROJECT_SCOPE_DENIAL || message.endsWith(` ${METHOD_DENIAL_SUFFIX}`)
}
