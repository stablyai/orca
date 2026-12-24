// Older hosts drop automation.list's selector and return every host's rows.
export const AUTOMATION_LIST_HOST_SCOPE_RUNTIME_CAPABILITY =
  'automation.list-host-scope.v1' as const
export const AUTOMATION_LIST_HOST_SCOPE_UPDATE_REQUIRED_MESSAGE =
  'Filtering automations by host requires a newer Orca server. Update the HUB and try again.'
// Owner preconditions prevent mutations against a host the user never saw.
export const AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY = 'automation.owner-fencing.v1' as const
export const AUTOMATION_OWNER_FENCING_UPDATE_REQUIRED_MESSAGE =
  'Editing automations on this host requires a newer Orca server. Update the HUB and try again.'
export const AUTOMATION_RERUN_UPDATE_REQUIRED_MESSAGE =
  'Rerunning a past run on this host requires a newer Orca server. Update the HUB and try again.'
export const AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY =
  'automation.create-idempotency.v1' as const
// Older hosts strip extraAgentArgs and would run without the user's arguments.
export const AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY =
  'automations.extra-agent-args.v1' as const
// Older hosts strip setupDecision and the update's workspace-mode precondition, then launch by their own setup policy.
export const AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY = 'automations.setup-choice.v1' as const
// Older hosts strip skipScheduleSpread and would spread a run the owner asked to start on time.
export const AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY =
  'automations.schedule-spread-opt-out.v1' as const
export const AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE =
  'Update Orca on this host to start an automation at its scheduled time instead of spreading it.'

// Surface-only hosts retain this capability when the complete picker setup contract ships.
export const AUTOMATION_SURFACE_RUNTIME_CAPABILITY = 'automations.surface.v1' as const

export const AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY = 'automations.launch-setup.v1' as const

export const AUTOMATION_RUNTIME_CAPABILITIES = [
  AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY,
  AUTOMATION_SURFACE_RUNTIME_CAPABILITY,
  AUTOMATION_LIST_HOST_SCOPE_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY
] as const

export const AUTOMATION_RUNTIME_CLIENT_CAPABILITIES = [
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY
] as const
