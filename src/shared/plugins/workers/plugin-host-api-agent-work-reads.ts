import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BOT_ITEM_LIMITS, BOT_ITEM_STATUSES } from '../../bots/bot-items'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '../../orchestration/fleet/orchestration-fleet-projection'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '../../orchestration/orchestration-run-pagination'
import { WORKER_TERMINAL_LIST_STATES } from '../../rpc-contract/orchestration/orchestration-worker-release-schemas-params'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Proposed: the bot and orchestration state the `orca` CLI prints with `--json`, read in process,
 *  so a dashboard plugin polls without starting an `orca` process per read. Rows are the runtime's
 *  own, as the CLI prints them, until their shapes are frozen. */

/** Not frozen: no minor counts proposed methods; the minor they are planned for. */
const PROPOSED_SINCE = 11

const id = lazyZodSchema(() => z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH))
const cursor = lazyZodSchema(() => z.string().min(1).max(2048))
const row = lazyZodSchema(() => z.record(z.string(), z.unknown()))
const rows = lazyZodSchema(() => z.array(row))
/** A bot's id, or its name as `orca bot list` prints it (any case). */
const bot = id

const workspacePsParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** At most this many workspaces. */
      limit: z.number().int().min(1).max(10_000).optional(),
      /** Each agent's wait (what it asks the person), as `--agent-wait`; reads screens, so poll it slowly. */
      includeAgentWait: z.literal(true).optional()
    })
    .optional()
)
const workspacePsResult = lazyZodSchema(() => z.looseObject({ worktrees: rows }))

const botListItemsParams = lazyZodSchema(() =>
  z.strictObject({
    bot,
    /** Default: the open statuses. */
    statuses: z.array(z.enum(BOT_ITEM_STATUSES)).min(1).optional(),
    /** Every status, done and cancelled included. */
    all: z.boolean().optional(),
    /** Only one chat's items (`chat:<id>` or the id). */
    chat: id.optional(),
    /** Only items linking this PR, URL or file. */
    link: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional(),
    limit: z.number().int().min(1).max(BOT_ITEM_LIMITS.listPageMax).optional(),
    /** The `nextCursor` of the previous page. */
    cursor: cursor.optional()
  })
)
const botListItemsResult = lazyZodSchema(() =>
  z.looseObject({ botId: z.string(), botName: z.string(), items: rows })
)
const botListWorkParams = lazyZodSchema(() => z.strictObject({ bot }))
const botListWorkResult = lazyZodSchema(() => z.looseObject({ botName: z.string(), items: rows }))
const botListChatsParams = lazyZodSchema(() =>
  z.strictObject({
    bot,
    /** Closed chats (earlier Home Chats) too. */
    all: z.boolean().optional()
  })
)
const botListChatsResult = lazyZodSchema(() => z.looseObject({ bot: z.string(), chats: rows }))

const orchestrationListRunsParams = lazyZodSchema(() =>
  z
    .strictObject({
      limit: z.number().int().min(1).max(ORCHESTRATION_RUN_PAGE_LIMIT).optional(),
      cursor: cursor.optional()
    })
    .optional()
)
const orchestrationListRunsResult = lazyZodSchema(() => z.looseObject({ runs: rows }))
const orchestrationListTasksParams = lazyZodSchema(() =>
  z.strictObject({
    /** The Run, as `orchestration.listRuns` gives its id. */
    run: id,
    status: z.enum(['pending', 'ready', 'dispatched', 'completed', 'failed', 'blocked']).optional(),
    /** Only tasks whose dependencies are done. */
    ready: z.boolean().optional(),
    /** Specs cut short, as `--brief`. */
    brief: z.boolean().optional()
  })
)
const orchestrationListTasksResult = lazyZodSchema(() =>
  z.looseObject({ runId: z.string(), tasks: rows })
)
const orchestrationListWorkersParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** Only this Run's workers. */
      run: id.optional(),
      terminalState: z.enum(WORKER_TERMINAL_LIST_STATES).optional(),
      /** Workers on paired servers too. */
      includeRemote: z.boolean().optional(),
      limit: z.number().int().min(1).max(ORCHESTRATION_FLEET_PAGE_MAX).optional(),
      /** The `page.nextCursor` of the previous page. */
      cursor: cursor.optional()
    })
    .optional()
)
const orchestrationListWorkersResult = lazyZodSchema(() => z.looseObject({ workers: rows }))
const orchestrationListGatesParams = lazyZodSchema(() =>
  z.strictObject({
    run: id,
    /** Only this task's gates. */
    task: id.optional(),
    status: z.enum(['pending', 'resolved', 'timeout']).optional()
  })
)
const orchestrationListGatesResult = lazyZodSchema(() =>
  z.looseObject({ runId: z.string(), gates: rows })
)
const orchestrationInboxParams = lazyZodSchema(() =>
  z
    .strictObject({
      limit: z.number().int().min(1).max(1000).optional(),
      /** Only one party's mail: a terminal handle or a `run:<id>` mailbox. */
      terminal: id.optional(),
      /** Only this Run's mail. */
      run: id.optional()
    })
    .optional()
)
const orchestrationInboxResult = lazyZodSchema(() => z.looseObject({ messages: rows }))

const read = {
  since: PROPOSED_SINCE,
  proposed: true,
  scope: 'any-workspace',
  mutation: false,
  surfaces: WORKER_ONLY
} as const

export const PLUGIN_AGENT_WORK_READS_API = {
  'workspace.ps': spec({
    ...read,
    summary:
      'Every workspace with its agents, as `orca worktree ps --json` gives them from this Orca (SSH and paired hosts included), before the CLI adds addresses and `terminalVerdict`.',
    capability: 'workspace:read',
    params: workspacePsParams,
    result: workspacePsResult
  }),
  'bot.listItems': spec({
    ...read,
    summary:
      "A bot's items, newest activity first, as `orca bot item list --bot <bot> --json` gives them.",
    capability: 'bots:read',
    params: botListItemsParams,
    result: botListItemsResult
  }),
  'bot.listWork': spec({
    ...read,
    summary:
      "A bot's work record, as `orca bot work list --bot <bot> --json` gives it without the CLI's `workspaces` (join `workspace.ps` rows on `bot`).",
    capability: 'bots:read',
    params: botListWorkParams,
    result: botListWorkResult
  }),
  'bot.listChats': spec({
    ...read,
    summary: "A bot's chats, newest first, as `orca bot chats --bot <bot> --json` gives them.",
    capability: 'bots:read',
    params: botListChatsParams,
    result: botListChatsResult
  }),
  'orchestration.listRuns': spec({
    ...read,
    summary: 'Orchestration Runs, as `orca orchestration run-list --json` gives them.',
    capability: 'orchestration:read',
    params: orchestrationListRunsParams,
    result: orchestrationListRunsResult
  }),
  'orchestration.listTasks': spec({
    ...read,
    summary:
      "A Run's tasks, as `orca orchestration task-list --run <run> --full --json` gives them.",
    capability: 'orchestration:read',
    params: orchestrationListTasksParams,
    result: orchestrationListTasksResult
  }),
  'orchestration.listWorkers': spec({
    ...read,
    summary:
      'Worker terminals, a page at a time, as `orca orchestration worker-list --full --json` gives them.',
    capability: 'orchestration:read',
    params: orchestrationListWorkersParams,
    result: orchestrationListWorkersResult
  }),
  'orchestration.listGates': spec({
    ...read,
    summary:
      "A Run's gates, as `orca orchestration gate-list --run <run> --full --json` gives them.",
    capability: 'orchestration:read',
    params: orchestrationListGatesParams,
    result: orchestrationListGatesResult
  }),
  'orchestration.inbox': spec({
    ...read,
    summary:
      'Orchestration messages with their bodies, as `orca orchestration inbox --full --json` gives them; reading marks nothing read.',
    capability: 'orchestration:read',
    params: orchestrationInboxParams,
    result: orchestrationInboxResult
  })
}
