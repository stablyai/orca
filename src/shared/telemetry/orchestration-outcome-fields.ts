export const DAILY_OUTCOME_MAX = 1_000_000

export const ORCHESTRATION_OUTCOMES_COUNT_KEYS = [
  'mail_eligible',
  'mail_unread',
  'mail_chat_held',
  'mail_enter_pending',
  'mail_offered_unread',
  'mail_never_offered',
  'questions_eligible',
  'questions_taken',
  'questions_unread_without_taker',
  'workers_succeeded',
  'workers_failed',
  'workers_stopped',
  'workers_abandoned',
  'workers_failed_circuit_broken',
  'workers_failed_settled_report',
  'workers_failed_worktree_creating',
  'workers_failed_worktree_created',
  'workers_failed_setup_start',
  'workers_failed_setup_wait',
  'workers_failed_terminal_create',
  'workers_failed_terminal_creating',
  'workers_failed_terminal_readying',
  'workers_failed_agent_readiness',
  'workers_failed_dispatch_input',
  'workers_failed_turn_observation'
] as const

export const AUTOMATION_RUNS_COUNT_KEYS = [
  'chat_completed',
  'chat_failed',
  'chat_cancelled',
  'chat_open',
  'terminal_completed',
  'terminal_failed',
  'terminal_cancelled',
  'terminal_open',
  'prelaunch_completed',
  'prelaunch_failed',
  'prelaunch_cancelled',
  'prelaunch_open',
  'failed_missing_code',
  'failed_unrecognized_code'
] as const
