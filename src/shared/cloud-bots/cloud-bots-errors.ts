// Error envelope and codes of the Orca Cloud Bots wire (C1, C1d): `{error:{code, message, retryable?}}`.
// Codes are data. Which one a request gets is decided by the server.
import * as z from 'zod'
import { openEnum } from './cloud-bots-wire-primitives'

export const CLOUD_BOTS_ERROR_CODES = [
  // Request shape and idempotency.
  'invalid_request',
  'unsupported_version',
  'request_id_conflict',
  'not_found',
  // Who is asking.
  'unauthenticated',
  'team_required',
  'forbidden',
  'capability_required',
  'not_member',
  // Bot setup.
  'bot_name_taken',
  'policy_rev_conflict',
  'etag_conflict',
  'admins_only',
  'secret_not_swappable',
  'environment_has_secrets',
  'repo_not_accessible',
  'bot_not_enabled',
  // Admission and capacity.
  'admission_closed',
  'capacity',
  'budget',
  'spend_cap_reached',
  'rate_limited',
  // Runs, tasks and writers.
  'run_stopped',
  'run_finished',
  'attempt_seen_mismatch',
  'takeover_conflict',
  'takeover_not_active',
  'writer_generation_mismatch',
  'publication_writing',
  // Approvals.
  'approval_stale',
  'approver_not_independent',
  'approve_denied',
  'not_a_question',
  // Dispatch (also C2).
  'image_unsupported',
  'ref_unreachable',
  'attempt_conflict',
  'entitlement',
  // Delegation (C1d).
  'consumer_mismatch',
  'consume_generation_mismatch',
  // Agent login (DESIGN 6.5.1).
  'agent_login_required',
  'agent_login_unavailable',
  'agent_usage_limited',
  'not_holder',
  // Publication and merge (DESIGN 7.6).
  'not_publishable',
  'merge_not_armed',
  'merge_policy_unmet',
  /** The artifact passed its retention (410, with `expiredAt`). */
  'artifact_expired',
  /** A person holds the workspace (409). */
  'taken_over',
  /** PUT routes: the Linear organization or GitHub repo isn't the team's. */
  'route_scope_not_owned',
  /** A route the bot's schedule owns can't be edited directly. */
  'route_managed_by_schedule',
  'push_too_large',
  // Enabling a bot whose active policy revision has no passing Test setup.
  'setup_required',
  // Server.
  'unavailable',
  'internal'
] as const
export type CloudBotsErrorCode = (typeof CLOUD_BOTS_ERROR_CODES)[number]

/** The usual HTTP status for each code. The server may pick another; clients read the body's code. */
export const CLOUD_BOTS_ERROR_STATUS: Record<CloudBotsErrorCode, number> = {
  invalid_request: 400,
  unsupported_version: 400,
  request_id_conflict: 409,
  not_found: 404,
  unauthenticated: 401,
  team_required: 403,
  forbidden: 403,
  capability_required: 403,
  not_member: 403,
  bot_name_taken: 409,
  policy_rev_conflict: 409,
  etag_conflict: 409,
  admins_only: 403,
  secret_not_swappable: 422,
  environment_has_secrets: 422,
  repo_not_accessible: 422,
  bot_not_enabled: 409,
  admission_closed: 503,
  capacity: 429,
  budget: 402,
  spend_cap_reached: 402,
  rate_limited: 429,
  run_stopped: 409,
  run_finished: 409,
  attempt_seen_mismatch: 409,
  takeover_conflict: 409,
  takeover_not_active: 409,
  writer_generation_mismatch: 409,
  publication_writing: 409,
  approval_stale: 409,
  approver_not_independent: 403,
  approve_denied: 403,
  not_a_question: 409,
  image_unsupported: 422,
  ref_unreachable: 422,
  attempt_conflict: 409,
  entitlement: 402,
  consumer_mismatch: 409,
  consume_generation_mismatch: 409,
  agent_login_required: 409,
  agent_login_unavailable: 409,
  agent_usage_limited: 429,
  not_holder: 403,
  not_publishable: 409,
  merge_not_armed: 409,
  merge_policy_unmet: 409,
  artifact_expired: 410,
  taken_over: 409,
  route_scope_not_owned: 403,
  route_managed_by_schedule: 409,
  push_too_large: 413,
  setup_required: 409,
  unavailable: 503,
  internal: 500
}

export const CloudBotsErrorBody = z.looseObject({
  error: z.looseObject({
    code: openEnum(CLOUD_BOTS_ERROR_CODES),
    message: z.string(),
    retryable: z.boolean().optional(),
    /** For `capacity` and `rate_limited`. */
    retryAfterMs: z.number().int().nonnegative().optional(),
    /** For `artifact_expired`. */
    expiredAt: z.number().int().nonnegative().optional(),
    /** For `entitlement`: billing's reason. */
    reason: z.string().optional()
  })
})
export type CloudBotsErrorBody = z.infer<typeof CloudBotsErrorBody>
