import * as z from 'zod'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import {
  agentKindSchema,
  launchSourceSchema,
  requestKindSchema
} from '../../telemetry/schemas/telemetry-property-schemas'
import { AgentArgs, LaunchPreferences, PromptDelivery } from './agent-session-params'
import { CreateTerminalTabCommand } from '../workspace-layout/workspace-layout-terminal-tab-params'
import type { LayoutApplyReply } from '../../workspace-layout/workspace-layout-command-types'
import type { RuntimeTerminalCreate } from '../../terminal/runtime/runtime-terminal-create-contract'

/** Read only with `windowTab`, from this machine's own window; a bad value drops, never refuses. */
export const windowTabStartInputParams = () => {
  const tuiAgent = z.string().refine(isTuiAgent)
  return {
    /** `agent_started` for this start; main records it once the spawn commits. */
    telemetry: z
      .object({
        agent_kind: agentKindSchema,
        launch_source: launchSourceSchema,
        request_kind: requestKindSchema
      })
      .optional()
      .catch(undefined),
    // Unchecked here: main's launch lifecycle checks it, so one it cannot read still gets a verdict.
    agentLaunch: z.unknown().optional(),
    /** The options `command` applies; main reads them through readLaunchSessionOptions. */
    launchSessionOptions: z.unknown().optional(),
    /** An agent main's planner builds the launch for (the OpenCode model start). */
    startupAgent: tuiAgent.optional().catch(undefined),
    agentArgs: AgentArgs.optional().catch(undefined),
    launchPreferences: LaunchPreferences.optional().catch(undefined),
    startupPrompt: z.string().optional().catch(undefined),
    startupPromptDelivery: PromptDelivery.optional().catch(undefined),
    /** View facts only: main hands them back to the view that attaches to this start. */
    initialAgentStatus: z
      .object({ agent: tuiAgent, prompt: z.string() })
      .optional()
      .catch(undefined),
    /** A draft the agent takes only once ready; main pastes it then. */
    draftPaste: z
      .object({ agent: tuiAgent, content: z.string().min(1) })
      .optional()
      .catch(undefined),
    /** The tab as the window drew it: main writes it inside this start, so no other start finds it unstarted. */
    windowTabCreate: CreateTerminalTabCommand.optional().catch(undefined)
  }
}

export type WindowTabCreateRefusal = Exclude<
  Extract<LayoutApplyReply, { ok: false }>['code'],
  'host_not_owned'
>

/** A one-call window tab create's answer; `host_not_owned` still throws, as main wrote nothing. */
export type WindowTabCreateReply =
  | { terminal: RuntimeTerminalCreate }
  /** Main refused the tab: nothing was written or started. */
  | { refused: WindowTabCreateRefusal }
  /** Main wrote the tab, and its start failed with this reason. */
  | { startFailure: string }
