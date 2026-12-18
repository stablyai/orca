import type {
  TopoUninstallEntryState,
  TopoUninstallPlan,
  TopoUninstallRunStepArgs,
  TopoUninstallStep
} from './topo-uninstall-types'

export function getTopoUninstallStepStates(
  plan: TopoUninstallPlan,
  step: TopoUninstallStep
): TopoUninstallEntryState[] {
  switch (step) {
    case 'agent-hooks':
      return plan.agents.map((entry) => entry.state)
    case 'cli-command':
      return plan.cliCommand ? [plan.cliCommand.state] : []
    case 'background-service':
      return plan.backgroundService ? [plan.backgroundService.state] : []
    case 'hook-scripts':
      return plan.hookScripts ? [plan.hookScripts.state] : []
    case 'ssh-hosts':
      return plan.hosts.map((entry) => entry.state)
    case 'terminal-daemon':
      return plan.terminalDaemon ? [plan.terminalDaemon.state] : []
  }
}

export function markTopoUninstallStepFailed(
  plan: TopoUninstallPlan,
  { step, only }: TopoUninstallRunStepArgs,
  detail: string
): TopoUninstallPlan {
  const fail = <T extends { state: TopoUninstallEntryState; detail: string | null }>(
    entry: T
  ): T => ({ ...entry, state: 'error', detail })
  const failListed = <T extends { state: TopoUninstallEntryState; detail: string | null }>(
    entries: T[],
    idOf: (entry: T) => string
  ): T[] => entries.map((entry) => (only && !only.includes(idOf(entry)) ? entry : fail(entry)))
  switch (step) {
    case 'agent-hooks':
      return { ...plan, agents: failListed(plan.agents, (entry) => entry.agent) }
    case 'cli-command':
      return { ...plan, cliCommand: plan.cliCommand && fail(plan.cliCommand) }
    case 'background-service':
      return { ...plan, backgroundService: plan.backgroundService && fail(plan.backgroundService) }
    case 'hook-scripts':
      return { ...plan, hookScripts: plan.hookScripts && fail(plan.hookScripts) }
    case 'ssh-hosts':
      return { ...plan, hosts: failListed(plan.hosts, (entry) => entry.hostId) }
    case 'terminal-daemon':
      return { ...plan, terminalDaemon: plan.terminalDaemon && fail(plan.terminalDaemon) }
  }
}
