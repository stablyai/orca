// Older hosts drop automation.list's selector and return every host's rows.
export const AUTOMATION_LIST_HOST_SCOPE_RUNTIME_CAPABILITY =
  'automation.list-host-scope.v1' as const
export const AUTOMATION_LIST_HOST_SCOPE_UPDATE_REQUIRED_MESSAGE =
  'Filtering automations by host requires a newer Topo server. Update the HUB and try again.'
// Owner preconditions prevent mutations against a host the user never saw.
export const AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY = 'automation.owner-fencing.v1' as const
export const AUTOMATION_OWNER_FENCING_UPDATE_REQUIRED_MESSAGE =
  'Editing automations on this host requires a newer Topo server. Update the HUB and try again.'
export const AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY =
  'automation.create-idempotency.v1' as const
// Older hosts strip extraAgentArgs and would run without the user's arguments.
export const AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY =
  'automations.extra-agent-args.v1' as const
// Older hosts strip setupDecision and the update's workspace-mode precondition, then launch by their own setup policy.
export const AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY = 'automations.setup-choice.v1' as const

// Surface-only hosts retain this capability when the complete picker setup contract ships.
export const AUTOMATION_SURFACE_RUNTIME_CAPABILITY = 'automations.surface.v1' as const

export const AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY = 'automations.launch-setup.v1' as const

// Older hosts lack the queue methods and strip maxParallelRuns from updates.
export const AUTOMATION_QUEUE_RUNTIME_CAPABILITY = 'automations.queue.v1' as const
export const AUTOMATION_QUEUE_UPDATE_REQUIRED_MESSAGE =
  'The automation queue requires a newer Topo server. Update the HUB and try again.'
// Hosts: accept steps and run-control methods. Clients: read paused/cancelled runs and step journals.
export const AUTOMATION_WORKFLOW_RUNTIME_CAPABILITY = 'automations.workflow-steps.v1' as const
export const AUTOMATION_WORKFLOW_UPDATE_REQUIRED_MESSAGE =
  'Workflow steps need a newer Topo on this host. Update Topo there and try again.'

export const AUTOMATION_RUNTIME_CAPABILITIES = [
  AUTOMATION_WORKFLOW_RUNTIME_CAPABILITY,
  AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY,
  AUTOMATION_SURFACE_RUNTIME_CAPABILITY,
  AUTOMATION_LIST_HOST_SCOPE_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY,
  AUTOMATION_QUEUE_RUNTIME_CAPABILITY
] as const

export const AUTOMATION_RUNTIME_CLIENT_CAPABILITIES = [
  AUTOMATION_WORKFLOW_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY
] as const
