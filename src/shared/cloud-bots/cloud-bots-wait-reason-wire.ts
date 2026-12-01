// C1: why a run waits (DESIGN 3.1). Split out of cloud-bots-run-wire.ts, which re-exports it. Same
// rules as the other wire files: a schema only, open to new values (an unknown one reads `unknown`).
import * as z from 'zod'

/**
 * Every exact wait reason the connector writes (DESIGN 3.1, 6.5.1, 7.6, 10, 13.6). The connector's
 * contract test (conn:src/cloud-bots/wait-reasons-contract.test.ts) reads its own source for every
 * reason it can write and fails if one is missing here, so this list can't drift.
 */
export const WAIT_REASONS = [
  'capacity',
  'budget',
  'budget_unavailable',
  'question',
  'review',
  'no_reviewer',
  'blocker',
  'host',
  'checks',
  'agent_login_needed',
  'agent_login_unverified',
  'agent_usage_limited',
  'policy_missing',
  'paused',
  'admission',
  'base_unresolved',
  'pr_closed',
  'merge_uncertain',
  'merge_head_changed'
] as const

/**
 * Every code after `publish_` the connector writes: a closed set (bots-architect ruling). The connector
 * names most of them itself (claim refusals, publication outcomes, swarm ancestry); Sandbox Control's
 * refusal codes listed here pass through, and any other one is written as `publish_refused` (its own
 * code goes to the operator log, never the wait reason).
 */
export const PUBLISH_WAIT_CODES = [
  'approval',
  'uncertain',
  'head_mismatch',
  'admission_closed',
  'binding_incomplete',
  'bot_not_enabled',
  'integration_required',
  'no_workspace',
  'not_accepted',
  'policy_rev_changed',
  'publish_off',
  'refused',
  'review_refused',
  'run_already_published',
  'run_stopped',
  'stale_dependency',
  'unknown_run',
  'unknown_task',
  'writer_changed',
  'workflow_change_needs_human',
  'lfs_change_needs_human',
  'lfs_check_failed'
] as const

const WAIT_TASK_KEY = '[a-z0-9][a-z0-9-]{0,47}'

/**
 * A WAIT_REASONS value, `task:<key>[,<key>…]` (the tasks a run waits on), or `publish_<code>` for a
 * PUBLISH_WAIT_CODES code (why publication needs a person). Anything else reads as `unknown`: a safety
 * net for an older client, since the connector writes only these.
 */
export const WaitReason = z
  .string()
  .regex(
    new RegExp(
      `^(${WAIT_REASONS.join('|')}|task:${WAIT_TASK_KEY}(,${WAIT_TASK_KEY}){0,15}|publish_(${PUBLISH_WAIT_CODES.join('|')}))$`
    )
  )
  .catch('unknown')
