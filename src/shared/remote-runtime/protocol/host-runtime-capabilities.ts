import {
  MANAGED_RUNTIME_INSTALL_MOBILE_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_INSTALL_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY
} from '../../agent-launch/installation/managed-runtime-install'
import {
  AGENT_CLI_UPDATE_CHAT_RUNTIME_CAPABILITY,
  AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY
} from '../../agent-launch/installation/agent-cli-update'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../host-catalog/remote-server-update'
import { SSH_TARGET_MANAGEMENT_RUNTIME_CAPABILITY } from '../ssh/ssh-target-management'
import { ENVIRONMENT_DOCTOR_RUNTIME_CAPABILITY } from '../../workspace-setup/environment-doctor/environment-doctor-runtime'
import { RUNTIME_BINARY_CHANNELS_CAPABILITY } from './runtime-binary-channel'

export const REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY = 'remote-runtime.shared-control.v1' as const
// Why conditional: only a desktop runtime holds the SSH registry managed servers are run from.
export const MANAGED_SERVER_RUNTIME_CAPABILITY = 'managedServer.v1' as const
// Phones may read and update this host's SSH-managed servers (managedServer.status/update, with
// pastLiveTerminals); same condition as managedServer.v1, since older hosts refuse phones them.
export const MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY = 'managedServer.mobile.v1' as const
// Why: clients offer "Resume automatic restores" only on hosts that can clear a recorded pause.
export const RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY = 'runtime.automatic-work.v1' as const
// Hosts without this capability ignore a request's expectedRuntimeSource; the CLI's pre-send probe
// is then the only fence.
export const RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY = 'runtime-source-fence.v1' as const
// Hosts with this capability publish settingsChanged, so a client keeps settings until it says otherwise.
export const SETTINGS_CHANGED_EVENT_RUNTIME_CAPABILITY =
  'runtime.settings-changed-event.v1' as const
// Why: hosts without it never computed their own usage; clients say to update instead of showing zeros.
export const USAGE_ANALYTICS_RUNTIME_CAPABILITY = 'usage.analytics.v1' as const
// settings.get/update carry hostNotifications and accept nativeChatQueueFollowUps/nativeChatCiResultLines; older hosts refuse them (strict).
// A Mac answers settings for the phones it relays, so read this from the host that answers the write.
export const HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY =
  'settings.host-notification-settings.v1' as const
// Why: clients offer Review with AI only on hosts that serve review.*; older hosts would refuse it.
export const AI_REVIEW_RUNTIME_CAPABILITY = 'review.ai-review.v1' as const

// The paired host itself: status, environments, control, updates and the servers it manages.
export const HOST_RUNTIME_CAPABILITIES = [
  'runtime.status.compat.v1',
  'runtime.environments.v1',
  REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY,
  RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY,
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY,
  MANAGED_RUNTIME_INSTALL_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_INSTALL_MOBILE_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  AGENT_CLI_UPDATE_CHAT_RUNTIME_CAPABILITY,
  AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY,
  RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY,
  SETTINGS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  SSH_TARGET_MANAGEMENT_RUNTIME_CAPABILITY,
  ENVIRONMENT_DOCTOR_RUNTIME_CAPABILITY,
  USAGE_ANALYTICS_RUNTIME_CAPABILITY,
  HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY,
  RUNTIME_BINARY_CHANNELS_CAPABILITY,
  AI_REVIEW_RUNTIME_CAPABILITY
] as const
