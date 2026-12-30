import { englishTranslate, type CopyTranslate } from '../i18n/english-translate'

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
// Older hosts strip keepWorkersOpen and would auto-release workers spawned by the automation.
export const AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY =
  'automations.keep-workers-open.v1' as const
export function automationKeepWorkersOpenUpdateRequiredMessage(
  t: CopyTranslate = englishTranslate
): string {
  return t(
    'automations.keepWorkersOpen.hostUpdateRequired',
    'Update Orca on this host to keep automation workers open by default.'
  )
}

// Surface-only hosts retain this capability when the complete picker setup contract ships.
export const AUTOMATION_SURFACE_RUNTIME_CAPABILITY = 'automations.surface.v1' as const

// Older hosts look every channel up in Slack.
export const AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY = 'automations.result-apps.v1' as const

// Host lists the channels a bot's results can go to (bots.resultPlaces); with an older one a place is typed.
export const AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY = 'automations.result-places.v1' as const

export const AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY = 'automations.launch-setup.v1' as const

export const AUTOMATION_RUNTIME_CAPABILITIES = [
  AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY,
  AUTOMATION_SURFACE_RUNTIME_CAPABILITY,
  AUTOMATION_LIST_HOST_SCOPE_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY,
  AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY,
  AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY,
  AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY
] as const

export const AUTOMATION_RUNTIME_CLIENT_CAPABILITIES = [
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY
] as const
/** A client that reads automation rules on messages in the host's own chat apps. */
export const AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY =
  'automations.chat-app-messages.v1' as const
/** The client reads Telegram message rules too. */
export const AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY =
  'automations.telegram-messages.v1' as const
/** The client reads rules on messages in Microsoft Teams too. */
export const AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY = 'automations.teams-messages.v1' as const
