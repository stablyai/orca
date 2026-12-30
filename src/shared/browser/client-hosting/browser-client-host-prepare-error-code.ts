import { ZodError } from 'zod'
import { BROWSER_CLIENT_HOST_AUTHORITY_MISMATCH_CODE } from './browser-client-host-protocol'
import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../../remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { readRuntimeRpcErrorCode } from '../../remote-runtime/rpc/runtime-rpc-error-code'

/** Stable prepare/lease/attach codes surfaced across IPC and in renderer diagnostics; never arbitrary prose or URLs. */
export const BROWSER_CLIENT_HOST_PREPARE_FAILURE_CODES = [
  'authenticated_browser_client_host_required',
  'browser_client_host_capability_required',
  BROWSER_CLIENT_HOST_AUTHORITY_MISMATCH_CODE,
  'browser_client_host_pairing_changed',
  'browser_client_host_runtime_identity_changed',
  'browser_client_host_runtime_not_ready',
  'browser_client_host_unavailable',
  'browser_host_ambiguous',
  'browser_host_capability_unavailable',
  'browser_host_connection_capacity',
  'browser_host_device_capacity',
  'browser_host_file_channel_command_protocol_required',
  'browser_host_file_channel_protocol_unsupported',
  'browser_host_identity_conflict',
  'browser_host_lease_reconnecting',
  'browser_host_lease_required',
  'browser_host_lease_stale',
  'browser_host_page_inventory_authority_mismatch',
  'browser_host_page_inventory_negotiation_incomplete',
  'browser_host_page_inventory_protocol_unsupported',
  'browser_host_reconciliation_protocol_dependencies_required',
  'browser_host_reconciliation_protocol_unsupported',
  'browser_host_reconnect_inventory_required',
  'browser_host_reconnect_protocol_unsupported',
  'browser_host_unavailable',
  'paired_runtime_browser_client_host_cleanup_pending',
  'paired_runtime_browser_client_host_profile_unavailable',
  'paired_runtime_browser_client_host_registry_closed',
  'remote_runtime_unavailable',
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  'runtime_manually_disconnected',
  'runtime_timeout',
  'unknown_tab_list_person'
] as const

const PREPARE_IPC_ALLOWLISTED_CODES = [
  ...BROWSER_CLIENT_HOST_PREPARE_FAILURE_CODES,
  'browser_error',
  'capability_unsupported',
  'invalid_argument',
  'invalid_params',
  'method_not_found',
  'runtime_compat_block',
  'runtime_rpc_queue_overloaded',
  'runtime_unavailable',
  'selector_ambiguous',
  'selector_not_found',
  'unauthorized',
  'runtime_error'
] as const

const PREPARE_IPC_ERROR_PREFIX = 'browser_client_host_prepare_failed'

/** Electron IPC strips Error.code; carry only an allowlisted token suffix so the renderer reads the real code without exposing prose or URLs. */
export function toBrowserClientHostPrepareIpcError(error: unknown): Error {
  if (error instanceof ZodError) {
    return new Error(`${PREPARE_IPC_ERROR_PREFIX}: invalid_params`)
  }
  if (error instanceof Error && error.message === RUNTIME_IDLE_STOPPED_MESSAGE) {
    return new Error(`${PREPARE_IPC_ERROR_PREFIX}: ${RUNTIME_IDLE_STOPPED_ERROR_CODE}`)
  }
  const code = readRuntimeRpcErrorCode(error, PREPARE_IPC_ALLOWLISTED_CODES)
  if (code && code !== 'other_code') {
    return new Error(`${PREPARE_IPC_ERROR_PREFIX}: ${code}`)
  }
  return new Error(PREPARE_IPC_ERROR_PREFIX)
}
