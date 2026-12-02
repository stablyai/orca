// `orca://cloud-bots/run?id=<run>[&task=<task key>]`: how `orca cloud bots open` hands a run to the
// Orca app. The app shows the run and, with a task, opens that task's worktree through the same path
// as the run view's Open button, which only an `operate` holder with an active takeover passes. The
// link never takes over, stops or changes anything; an id the reader can't see is "not found".
import { RunId, TaskKey } from '../cloud-bots/cloud-bots-wire-primitives'

export const CLOUD_BOTS_RUN_DEEP_LINK = 'orca://cloud-bots/run'

export type CloudBotRunOpenLink = { runId: string; taskKey: string | null }

/** The run (and task) an `orca://cloud-bots/run?…` argument names, or null for anything else. */
export function parseCloudBotRunOpenLink(value: string): CloudBotRunOpenLink | null {
  if (!value.startsWith(`${CLOUD_BOTS_RUN_DEEP_LINK}?`)) {
    return null
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const keys = [...url.searchParams.keys()]
  // Exactly `id`, optionally `task`, each once: nothing else rides on the link.
  if (keys.some((key) => key !== 'id' && key !== 'task') || new Set(keys).size !== keys.length) {
    return null
  }
  const runId = url.searchParams.get('id')
  const task = url.searchParams.get('task')
  if (!runId || !RunId.safeParse(runId).success) {
    return null
  }
  if (task !== null && !TaskKey.safeParse(task).success) {
    return null
  }
  return { runId, taskKey: task }
}

export function formatCloudBotRunOpenLink(link: CloudBotRunOpenLink): string {
  const params = new URLSearchParams({ id: link.runId })
  if (link.taskKey) {
    params.set('task', link.taskKey)
  }
  return `${CLOUD_BOTS_RUN_DEEP_LINK}?${params.toString()}`
}
