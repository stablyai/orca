import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  isOrcadUncountedTerminalsDeferral,
  isOrcadUpdateChatsDeferral,
  ORCAD_UPDATE_TERMINALS_RUNNING_CODE
} from '../../remote-runtime/orcad-lifecycle/orcad-managed-runtime'

const UPDATE_REASONS = [
  'none',
  'live_terminals',
  'chat_handoff',
  'managed_deferred',
  'runtime_changed',
  'version_mismatch',
  'status_unavailable',
  'release_not_ready',
  'requested_version_unavailable',
  'check_failed',
  'updater_timeout',
  'download_failed',
  'download_incomplete',
  'install_failed',
  'reconnect_timeout',
  'managed_check_failed',
  'managed_update_failed',
  'other'
] as const
const UPLOAD_FAILS = [
  'old_host',
  'over_limit',
  'missing',
  'permission_denied',
  'skipped',
  'prepare_failed',
  'transfer_failed',
  'stalled'
] as const
const HOST_KEYS = [
  'host_ok',
  'host_transport_down',
  'host_status_unavailable',
  'host_access_revoked',
  'host_server_replaced',
  'host_incompatible',
  'shared_control_wake_probe_ok',
  'shared_control_wake_probe_unresponsive'
] as const
const STAGED_REPLY_KEYS = [
  'bot_item_staged_reply_ok',
  'bot_item_staged_reply_expired',
  'bot_item_staged_reply_malformed',
  'bot_item_staged_reply_timeout',
  'bot_item_staged_reply_disconnected',
  'bot_item_staged_reply_aborted',
  'bot_item_staged_reply_capacity'
] as const
const RENDERER_KEYS = [
  'browser_ok',
  'browser_page_changed',
  'browser_page_missing',
  'browser_refused',
  'browser_unsupported',
  'browser_unavailable',
  'browser_retry_exhausted',
  'upload_ok',
  'upload_retry_ok',
  'upload_held',
  'upload_retry_held',
  ...UPLOAD_FAILS.map((k) => `upload_initial_${k}` as const),
  ...UPLOAD_FAILS.map((k) => `upload_retry_${k}` as const),
  'bot_item_show_ok',
  'bot_item_show_worker_deadline',
  'bot_item_show_timeout',
  'bot_item_show_busy',
  'bot_item_show_unavailable',
  'bot_item_show_reply_too_large',
  'bot_item_show_disconnected',
  'bot_item_show_not_found',
  'bot_item_show_forbidden',
  'bot_item_show_rpc_error',
  'doc_preview_recover_ok',
  'doc_preview_recover_fail',
  'editor_save_wake_ok',
  'editor_save_owner_changed',
  'client_hosted_page_recover_ok',
  'client_hosted_page_recover_host_unavailable',
  'client_hosted_page_recover_wake_failed'
] as const

const SOURCES = ['ssh_managed', 'supervised_orcad', 'interactive', 'unknown'] as const
export type RemoteServerUpdateSource = (typeof SOURCES)[number]
export type RemoteServerUpdateReason = (typeof UPDATE_REASONS)[number]
export type RemoteUploadFailureCategory = (typeof UPLOAD_FAILS)[number]
export type RemoteOutcomeHostCounterKey = (typeof HOST_KEYS)[number]
export type RemoteOutcomeRendererCounterKey = (typeof RENDERER_KEYS)[number]
export const REMOTE_OUTCOME_COUNTER_KEYS = [
  ...HOST_KEYS,
  ...STAGED_REPLY_KEYS,
  ...RENDERER_KEYS
] as const
export type RemoteOutcomeCounterKey = (typeof REMOTE_OUTCOME_COUNTER_KEYS)[number]
export const REMOTE_OUTCOME_MAX_DAILY_COUNT = 1_000_000
export const classifyManagedUpdateDeferral = (code: string): RemoteServerUpdateReason =>
  isOrcadUpdateChatsDeferral(code)
    ? 'chat_handoff'
    : code === ORCAD_UPDATE_TERMINALS_RUNNING_CODE || isOrcadUncountedTerminalsDeferral(code)
      ? 'live_terminals'
      : 'managed_deferred'

const optCount = () => z.number().int().positive().max(REMOTE_OUTCOME_MAX_DAILY_COUNT).optional()
type CounterShape = Record<RemoteOutcomeCounterKey, ReturnType<typeof optCount>>
export const remoteOutcomesEventSchemas = {
  backend_hosted_browser_restart: lazyZodSchema(() =>
    z
      .object({
        outcome: z.enum(['restored', 'lease_expired', 'route_failed', 'proxy_change_failed'])
      })
      .strict()
  ),
  remote_server_update_result: lazyZodSchema(() =>
    z
      .object({
        source: z.enum(SOURCES),
        result: z.enum(['ok', 'failed', 'deferred', 'current']),
        reason: z.enum(UPDATE_REASONS)
      })
      .strict()
  ),
  remote_outcome_observed: lazyZodSchema(() => z.object({ key: z.enum(RENDERER_KEYS) }).strict()),
  remote_outcomes_daily: lazyZodSchema(() => {
    const entries = REMOTE_OUTCOME_COUNTER_KEYS.map((k) => [k, optCount()])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: REMOTE_OUTCOME_COUNTER_KEYS exhaustively maps every RemoteOutcomeCounterKey to optCount().
    const c = Object.fromEntries(entries) as CounterShape
    return z.object({ usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), ...c }).strict()
  })
} as const
