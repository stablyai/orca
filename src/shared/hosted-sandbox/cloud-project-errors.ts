// Friendly copy for Cloud project failures (glossary: project, workspace, sandbox). Falls back to the
// environment copy for transport and sign-in failures, which read the same for both.
import type { OrcaCloudEnvironmentError } from './hosted-environment-api'
import { hostedEnvironmentErrorMessage } from './hosted-environment-errors'

const REASON_MESSAGES: Record<string, string> = {
  name_taken:
    'Another Orca Cloud project already uses this project’s name. Rename the project and try again.',
  environment_limit: 'Your team has reached its Orca Cloud project limit. Remove one first.',
  stale_revision: 'Someone else changed this project in Orca Cloud at the same time. Try again.',
  admin_required: 'Only owners and admins can change this project in Orca Cloud.',
  org_admin_required: 'Only owners and admins can change this project in Orca Cloud.',
  repo_not_in_project:
    'This repository isn’t part of the project in Orca Cloud. Sync the project and try again.',
  cloud_project_not_found: 'This project no longer exists in Orca Cloud. Turn Orca Cloud on again.',
  env_var_is_secret: 'One name is both a variable and a secret. Keep it as one of them.',
  env_var_limit: 'Orca Cloud takes up to 50 variables per project.',
  env_vars_too_large: 'The project’s variables are too large for Orca Cloud (16 KB in total).',
  build_secret_limit: 'Too many secrets are used during setup. Mark some as runtime only.',
  secret_duplicate: 'A secret name is listed twice.',
  reserved_name: 'Orca manages this variable in cloud workspaces. Pick another name.',
  invalid_name: 'Use capital letters, digits and underscores, not starting with a digit.',
  invalid_value: 'Enter a value.',
  value_too_large: 'Values can be up to 8 KB.',
  subscription_token_refused:
    'This is a Claude or ChatGPT subscription token, so it can’t be saved as a secret.',
  cloud_projects_unavailable: 'Orca Cloud projects aren’t available yet.',
  invalid_scope: 'Pick where to save the value: the project, just you, or this workspace.',
  sandbox_id: 'This workspace isn’t an Orca Cloud workspace of this project.',
  workspace_not_found:
    'This workspace isn’t yours, or it isn’t an Orca Cloud workspace of this project.'
}

export function cloudProjectErrorMessage(code: string, reason?: string | null): string {
  if (reason && REASON_MESSAGES[reason]) {
    return REASON_MESSAGES[reason]
  }
  if (code === 'not_found') {
    return 'This project no longer exists in Orca Cloud.'
  }
  return hostedEnvironmentErrorMessage(code, reason)
}

export function cloudProjectError(code: string, reason?: string | null): OrcaCloudEnvironmentError {
  return {
    code,
    ...(reason ? { reason } : {}),
    message: cloudProjectErrorMessage(code, reason)
  }
}
