import { AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY } from '../../ai-vault/contracts/ai-vault-runtime-capabilities'
import { ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY } from '../../agent-usage/rate-limits/rate-limit-usage-updates'
import { GIT_REVERT_CONFLICT_CLIENT_CAPABILITY } from '../../git/commands/git-commit-action'
import { GIT_GRAPH_TAB_CAPABILITY } from '../../source-control/runtime/git-graph-capabilities'
import { STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES } from '../../agent-session/capabilities/structured-agent-session-renderer-client-capabilities'
import { AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY } from '../../agent-session/capabilities/agent-session-runtime-capabilities'
import {
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
  SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY
} from './session-tabs-runtime-capabilities'
import {
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  WORKTREE_BACKGROUND_REMOVAL_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY
} from './worktree-runtime-capabilities'
import {
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY
} from '../../terminal/quick-commands/terminal-quick-command-capabilities'
import { TERMINAL_HOST_PANE_RESPAWN_CLIENT_CAPABILITY } from '../../terminal/pty/lifecycle/host-pane-respawn-capability'
import {
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY
} from '../../automations/automation-runtime-capabilities'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../../google/google-connect-types'
import { SKILL_INSTALL_RESULT_V2_CAPABILITY } from '../../skills/capabilities/skill-install-capability'
import {
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  BOTS_ITEM_REASSIGN_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY,
  BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY,
  ITEM_WAIT_ENDED_CAPABILITY
} from '../../bot-runtime-capabilities'
import { JIRA_REFUSED_SITES_CLIENT_CAPABILITY } from '../../jira/jira-client-capabilities'
import { LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY } from '../../linear/linear-client-capabilities'
import { MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../relay/mobile-desktop-relay-contract'
import { RUNTIME_BINARY_CHANNELS_CAPABILITY } from './runtime-binary-channel'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../orchestration/orchestration-runtime-capabilities'

/** What the browser client advertises in its handshake with the host it is paired to. */
export const WEB_RUNTIME_CLIENT_CAPABILITIES = [
  ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY,
  GIT_GRAPH_TAB_CAPABILITY,
  GIT_REVERT_CONFLICT_CLIENT_CAPABILITY,
  // The desktop's chat, over the same `agentSession.*` calls.
  ...STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES,
  SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY,
  SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY,
  AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_BACKGROUND_REMOVAL_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
  // Same renderer as paired desktop: rebinds its view when the host respawns a terminal pane.
  TERMINAL_HOST_PANE_RESPAWN_CLIENT_CAPABILITY,
  // Same renderer as the desktop: a restored, unconfirmed agent row shows as identity only.
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  GOOGLE_TRIGGERS_RUNTIME_CAPABILITY,
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY,
  // History's Show more counts the rows a host hid, so a chat may list once.
  AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY,
  // Browser window driven by the user: worker approvals and dock owner actions count as a person.
  ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY,
  // Renders Discord/Telegram/Lark/iMessage chat origins; without it the host sends `side`.
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  // Shared Bots UI lists Waiting items; without it the host sends them as In progress.
  BOTS_ITEM_WAITING_CAPABILITY,
  // Shared Bots UI renders wait_ended and reassigned activity events; without them the host strips both.
  ITEM_WAIT_ENDED_CAPABILITY,
  BOTS_ITEM_REASSIGN_CAPABILITY,
  // Shared Bots UI shows Needs you items past the legacy age cutoff.
  BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY,
  // Shared Skills UI renders status 'cancelled'; without it the host rewrites it to 'failed'.
  SKILL_INSTALL_RESULT_V2_CAPABILITY,
  // Shared Linear UI offers to reconnect a refused workspace; without it the host leaves it out.
  LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY,
  // The same for a refused Jira site.
  JIRA_REFUSED_SITES_CLIENT_CAPABILITY,
  // Hears the server's relay host list change, so a shared SSH host appears without a reload.
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  // Streams of a host the server relays to: it routes their binary frames by channel.
  RUNTIME_BINARY_CHANNELS_CAPABILITY
] as const
