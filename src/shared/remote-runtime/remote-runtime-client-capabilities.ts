import {
  AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY,
  AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY
} from '../agent-session/capabilities/agent-session-runtime-capabilities'
import {
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY
} from '../automations/automation-runtime-capabilities'
import {
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY
} from './protocol/worktree-runtime-capabilities'
import {
  SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
  SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY
} from './protocol/session-tabs-runtime-capabilities'
import type { RuntimeCapability } from './protocol/protocol-version'
import {
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY
} from '../terminal/quick-commands/terminal-quick-command-capabilities'
import { AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY } from '../agent-session/background-tasks/agent-session-background-task-finished-runs-capability'
import { AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY } from '../agent-session/background-tasks/agent-session-background-task-child-views-capability'
import { SKILL_INSTALL_RESULT_V2_CAPABILITY } from '../skills/capabilities/skill-install-capability'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../sidebar-list/feed/sidebar-inputs-switch'
import { WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY } from '../worktree/metadata/workspace-unread-raise-capability'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../google/google-connect-types'
import { FLEET_TRIGGERS_RUNTIME_CAPABILITY } from '../automation-fleet-triggers'
import {
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  BOTS_ITEM_REASSIGN_CAPABILITY,
  ITEM_WAIT_ENDED_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY,
  BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY
} from '../bot-runtime-capabilities'
import { JIRA_REFUSED_SITES_CLIENT_CAPABILITY } from '../jira/jira-client-capabilities'
import { LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY } from '../linear/linear-client-capabilities'
import {
  COMPRESSED_FRAMES_CLIENT_CAPABILITY,
  compressedFramesDisabled
} from './e2ee/paired-e2ee-compressed-frame'

// Keep every remote request transport on the same mixed-version capability contract.
export function remoteRuntimeClientCapabilities(
  additionalCapabilities: readonly RuntimeCapability[] = []
): RuntimeCapability[] {
  return Array.from(
    new Set([
      AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY,
      AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
      // Reads Gmail and Calendar automation rules without crashing.
      GOOGLE_TRIGGERS_RUNTIME_CAPABILITY,
      FLEET_TRIGGERS_RUNTIME_CAPABILITY,
      AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
      AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
      AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY,
      AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY,
      AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY,
      AGENT_SESSION_TURN_ITEM_CAPABILITY,
      SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
      SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
      AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
      SKILL_INSTALL_RESULT_V2_CAPABILITY,
      WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
      WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
      WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
      AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
      REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
      REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
      TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY,
      TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
      // Reads Waiting items; without it the host shows them as In progress.
      BOTS_ITEM_WAITING_CAPABILITY,
      BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY,
      // Draws items' wait_ended events; without it the host leaves them out.
      ITEM_WAIT_ENDED_CAPABILITY,
      // Draws items' reassigned events on paired desktop/CLI; mobile gates separately until supported.
      BOTS_ITEM_REASSIGN_CAPABILITY,
      // Renders Discord/Telegram/Lark/iMessage chat origins; without it the host sends `side`.
      BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
      // Offers to reconnect a refused Linear workspace; without it the host leaves it out.
      LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY,
      // The same for a refused Jira site.
      JIRA_REFUSED_SITES_CLIENT_CAPABILITY,
      // Switch point: every desktop socket, browser hosting's included, leaves the unread flag to
      // a host that raises it.
      ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? [WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY] : []),
      // Every client sending this list inflates (desktop/CLI: remote-runtime-sealed-frame; mobile: its channel).
      ...(compressedFramesDisabled() ? [] : [COMPRESSED_FRAMES_CLIENT_CAPABILITY]),
      ...additionalCapabilities
    ])
  )
}
