import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { botGroupReplyMentions } from './bot-group-mentions'

const BOT_GROUP_ORCHESTRATION_MAX_STAGES = 6
const BOT_GROUP_ORCHESTRATION_MAX_TASKS = 24
const BOT_GROUP_ORCHESTRATION_TITLE_MAX = 120
const BOT_GROUP_ORCHESTRATION_INSTRUCTION_MAX = 4_000
const BOT_GROUP_ORCHESTRATION_SUMMARY_MAX = 500
const BOT_GROUP_ORCHESTRATION_ERROR_MAX = 500

export const BotGroupOrchestrationModeSchema = lazyZodSchema(() =>
  z.enum(['broadcast', 'sequential', 'coordinator'])
)

export const BotGroupOrchestrationFailurePolicySchema = lazyZodSchema(() =>
  z.enum(['continue', 'stop'])
)

export const BotGroupOrchestrationConfigSchema = lazyZodSchema(() =>
  z.object({
    mode: BotGroupOrchestrationModeSchema,
    /** Coordinator bot id in coordinator mode; absent defaults to the first active local member. */
    coordinatorBotId: z.string().min(1).optional(),
    /** Whether the coordinator summarizes after worker stages finish (default true). */
    synthesize: z.boolean().optional(),
    /** Whether a failed worker task lets remaining stages/synthesis continue (default) or stops them. */
    onTaskFailure: BotGroupOrchestrationFailurePolicySchema.optional()
  })
)

export const BotGroupOrchestrationTaskStatusSchema = lazyZodSchema(() =>
  z.enum(['pending', 'running', 'completed', 'failed', 'stopped', 'skipped'])
)

export const BotGroupOrchestrationReasonCodeSchema = lazyZodSchema(() =>
  z.enum([
    'stoppedDuringPlanning',
    'planningFailed',
    'botUnavailable',
    'reservationUnavailable',
    'turnFailed',
    'stoppedByOwner',
    'memberRemoved',
    'fallbackMentioned',
    'fallbackSequential'
  ])
)

export const BotGroupOrchestrationTaskSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    botName: z.string().min(1),
    instruction: z.string().max(BOT_GROUP_ORCHESTRATION_INSTRUCTION_MAX),
    status: BotGroupOrchestrationTaskStatusSchema,
    operationId: z.string().min(1).optional(),
    messageId: z.string().min(1).optional(),
    error: z.string().max(BOT_GROUP_ORCHESTRATION_ERROR_MAX).optional(),
    errorCode: BotGroupOrchestrationReasonCodeSchema.optional().catch(undefined)
  })
)

export const BotGroupOrchestrationStageSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    title: z.string().max(BOT_GROUP_ORCHESTRATION_TITLE_MAX),
    kind: z.enum(['workers', 'synthesize']),
    status: z.enum(['pending', 'running', 'completed', 'failed', 'stopped']),
    tasks: z.array(BotGroupOrchestrationTaskSchema)
  })
)

export const BotGroupOrchestrationRunSchema = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['coordinator', 'sequential']),
    status: z.enum(['planning', 'running', 'completed', 'failed', 'stopped']),
    coordinatorBotId: z.string().min(1).optional(),
    coordinatorBotName: z.string().min(1).optional(),
    /** Scoped participant ids for targeted multi-mention runs; absent includes all active local room members. */
    participantBotIds: z.array(z.string().min(1)).optional(),
    planOperationId: z.string().min(1).optional(),
    summary: z.string().max(BOT_GROUP_ORCHESTRATION_SUMMARY_MAX).optional(),
    summaryCode: BotGroupOrchestrationReasonCodeSchema.optional().catch(undefined),
    fallbackUsed: z.literal(true).optional(),
    synthesize: z.boolean(),
    onTaskFailure: BotGroupOrchestrationFailurePolicySchema,
    /** 0-based active stage index; -1 while the coordinator is planning. */
    activeStageIndex: z.number().int().min(-1),
    stages: z.array(BotGroupOrchestrationStageSchema)
  })
)

export const BotGroupOrchestrationStepSchema = lazyZodSchema(() =>
  z.object({
    role: z.enum(['plan', 'task', 'synthesize']),
    stageIndex: z.number().int().min(0),
    stageCount: z.number().int().min(1),
    stageTitle: z.string().max(BOT_GROUP_ORCHESTRATION_TITLE_MAX),
    instruction: z.string().max(BOT_GROUP_ORCHESTRATION_INSTRUCTION_MAX).optional(),
    parallelCount: z.number().int().min(1).optional()
  })
)

export type BotGroupOrchestrationMode = z.infer<typeof BotGroupOrchestrationModeSchema>
export type BotGroupOrchestrationFailurePolicy = z.infer<
  typeof BotGroupOrchestrationFailurePolicySchema
>
export type BotGroupOrchestrationConfig = z.infer<typeof BotGroupOrchestrationConfigSchema>
export type BotGroupOrchestrationTaskStatus = z.infer<typeof BotGroupOrchestrationTaskStatusSchema>
export type BotGroupOrchestrationReasonCode = z.infer<typeof BotGroupOrchestrationReasonCodeSchema>
export type BotGroupOrchestrationTask = z.infer<typeof BotGroupOrchestrationTaskSchema>
export type BotGroupOrchestrationStage = z.infer<typeof BotGroupOrchestrationStageSchema>
export type BotGroupOrchestrationRun = z.infer<typeof BotGroupOrchestrationRunSchema>
export type BotGroupOrchestrationStep = z.infer<typeof BotGroupOrchestrationStepSchema>

export const DEFAULT_BOT_GROUP_ORCHESTRATION: BotGroupOrchestrationConfig = {
  mode: 'coordinator',
  synthesize: true,
  onTaskFailure: 'continue'
}

export type OrchestrationBotCandidate = {
  id: string
  name: string
  agent?: string
  specialty?: string
}

type ParsedOrchestrationPlan =
  | { kind: 'direct'; summary?: string }
  | {
      kind: 'plan'
      summary?: string
      synthesize: boolean
      stages: BotGroupOrchestrationStage[]
    }
  | { kind: 'invalid'; reason: string }

/** Effective orchestration config for a room; older rooms without one stay in legacy broadcast mode. */
export function resolveBotGroupOrchestration(
  config: BotGroupOrchestrationConfig | undefined
): Required<Pick<BotGroupOrchestrationConfig, 'mode' | 'synthesize' | 'onTaskFailure'>> & {
  coordinatorBotId?: string
} {
  return {
    mode: config?.mode ?? 'broadcast',
    ...(config?.coordinatorBotId ? { coordinatorBotId: config.coordinatorBotId } : {}),
    synthesize: config?.synthesize ?? true,
    onTaskFailure: config?.onTaskFailure ?? 'continue'
  }
}

/** Counts unique active (non-paused) local group members included in `audience`. */
export function countActiveLocalOrchestrationBots(
  group: { members: readonly { botId: string }[] },
  bots: readonly { id: string; paused?: boolean }[],
  audience: readonly string[]
): number {
  const localIds = new Set(group.members.map((member) => member.botId))
  const seen = new Set<string>()
  let activeCount = 0
  for (const id of audience) {
    if (!localIds.has(id) || seen.has(id)) {
      continue
    }
    seen.add(id)
    const bot = bots.find((candidate) => candidate.id === id)
    if (bot !== undefined && !bot.paused) {
      activeCount++
    }
  }
  return activeCount
}

/** Whether this post should be orchestrated instead of fanning out to all targeted local bots at once. */
export function shouldOrchestrateBotGroupPost(params: {
  hasCommand: boolean
  group: {
    members: readonly { botId: string }[]
    orchestration?: BotGroupOrchestrationConfig
  }
  bots: readonly (OrchestrationBotCandidate & { paused?: boolean })[]
  audience: readonly string[]
}): boolean {
  const { hasCommand, group, bots, audience } = params
  if (hasCommand) {
    return false
  }
  const config = resolveBotGroupOrchestration(group.orchestration)
  if (config.mode === 'broadcast') {
    return false
  }
  return countActiveLocalOrchestrationBots(group, bots, audience) >= 2
}

/** Resolves the coordinator bot for a room, falling back to the first active local candidate. */
export function pickOrchestrationCoordinator<T extends { id: string }>(
  candidates: readonly T[],
  configuredCoordinatorId?: string
): T | undefined {
  if (configuredCoordinatorId) {
    const found = candidates.find((candidate) => candidate.id === configuredCoordinatorId)
    if (found) {
      return found
    }
  }
  return candidates[0]
}

export function isOrchestrationRunActive(
  run: Pick<BotGroupOrchestrationRun, 'status'> | undefined
): boolean {
  return run?.status === 'planning' || run?.status === 'running'
}

export function isOrchestrationTaskSettled(status: BotGroupOrchestrationTaskStatus): boolean {
  return status !== 'pending' && status !== 'running'
}

const RawPlanTaskSchema = lazyZodSchema(() =>
  z.object({
    bot: z.string().optional(),
    botId: z.string().optional(),
    name: z.string().optional(),
    instruction: z.string().optional(),
    task: z.string().optional()
  })
)

const RawPlanStageSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().optional(),
    title: z.string().optional(),
    name: z.string().optional(),
    tasks: z.array(RawPlanTaskSchema)
  })
)

const RawPlanPayloadSchema = lazyZodSchema(() =>
  z.object({
    summary: z.string().optional(),
    synthesize: z.boolean().optional(),
    stages: z.array(RawPlanStageSchema)
  })
)

function trimText(value: string | undefined, max: number): string {
  const cleaned = value?.replace(/\s+/g, ' ').trim() ?? ''
  return cleaned ? sliceAtCodeUnitLimit(cleaned, max) : ''
}

function trimMultiline(value: string | undefined, max: number): string {
  const cleaned = value?.trim() ?? ''
  return cleaned ? sliceAtCodeUnitLimit(cleaned, max) : ''
}

/** Extract the last fenced `orca-plan` block, or a fenced `json` block declaring `stages`. */
function extractOrchestrationPlanJson(replyText: string): string | null {
  const explicitMatches = [...replyText.matchAll(/```orca-plan[ \t]*\r?\n([\s\S]*?)```/gi)]
  if (explicitMatches.length > 0) {
    return explicitMatches.at(-1)?.[1]?.trim() ?? null
  }
  const jsonMatches = [...replyText.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)]
  for (let index = jsonMatches.length - 1; index >= 0; index -= 1) {
    const candidate = jsonMatches[index]?.[1]?.trim() ?? ''
    if (candidate.startsWith('{') && /"stages"\s*:/i.test(candidate)) {
      return candidate
    }
  }
  return null
}

function matchCandidate(
  task: z.infer<typeof RawPlanTaskSchema>,
  candidates: readonly OrchestrationBotCandidate[]
): OrchestrationBotCandidate | undefined {
  const byId = task.botId?.trim()
  if (byId) {
    const exactId = candidates.find((candidate) => candidate.id === byId)
    if (exactId) {
      return exactId
    }
  }
  const rawName = (task.bot ?? task.name ?? '').trim().replace(/^@+/, '').trim()
  if (!rawName) {
    return undefined
  }
  const lowered = rawName.toLowerCase()
  const exactName = candidates.find((candidate) => candidate.name.toLowerCase() === lowered)
  if (exactName) {
    return exactName
  }
  return candidates.find((candidate) => candidate.id === rawName)
}

/** Parses and sanitizes the coordinator's structured DAG plan against active local worker candidates. */
export function parseBotGroupOrchestrationPlan(
  replyText: string,
  candidates: readonly OrchestrationBotCandidate[],
  defaultSynthesize: boolean
): ParsedOrchestrationPlan {
  const rawJson = extractOrchestrationPlanJson(replyText)
  if (!rawJson) {
    return { kind: 'invalid', reason: 'missingPlanBlock' }
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(rawJson)
  } catch {
    return { kind: 'invalid', reason: 'invalidJson' }
  }
  const parsed = RawPlanPayloadSchema.safeParse(decoded)
  if (!parsed.success) {
    return { kind: 'invalid', reason: 'invalidSchema' }
  }
  const summary = trimText(parsed.data.summary, BOT_GROUP_ORCHESTRATION_SUMMARY_MAX) || undefined
  const synthesize = parsed.data.synthesize ?? defaultSynthesize
  if (parsed.data.stages.length === 0) {
    return { kind: 'direct', ...(summary ? { summary } : {}) }
  }
  const stages: BotGroupOrchestrationStage[] = []
  let totalTasks = 0
  for (const rawStage of parsed.data.stages) {
    if (stages.length >= BOT_GROUP_ORCHESTRATION_MAX_STAGES) {
      break
    }
    const seenInStage = new Set<string>()
    const tasks: BotGroupOrchestrationTask[] = []
    for (const rawTask of rawStage.tasks) {
      if (totalTasks >= BOT_GROUP_ORCHESTRATION_MAX_TASKS) {
        break
      }
      const candidate = matchCandidate(rawTask, candidates)
      if (!candidate || seenInStage.has(candidate.id)) {
        continue
      }
      seenInStage.add(candidate.id)
      const instruction =
        trimMultiline(
          rawTask.instruction ?? rawTask.task,
          BOT_GROUP_ORCHESTRATION_INSTRUCTION_MAX
        ) || 'Respond to the owner request based on your specialty and prior stage outputs.'
      tasks.push({
        botId: candidate.id,
        botName: candidate.name,
        instruction,
        status: 'pending'
      })
      totalTasks += 1
    }
    if (tasks.length === 0) {
      continue
    }
    const stageNumber = stages.length + 1
    const title =
      trimText(rawStage.title ?? rawStage.name, BOT_GROUP_ORCHESTRATION_TITLE_MAX) ||
      `Stage ${stageNumber}`
    stages.push({
      id: trimText(rawStage.id, 64) || `stage-${stageNumber}`,
      title,
      kind: 'workers',
      status: 'pending',
      tasks
    })
  }
  if (stages.length === 0) {
    return { kind: 'invalid', reason: 'noValidWorkers' }
  }
  return {
    kind: 'plan',
    ...(summary ? { summary } : {}),
    synthesize,
    stages
  }
}

/** Appends the final coordinator synthesis stage when enabled and worker stages exist. */
export function withSynthesisStage(
  stages: readonly BotGroupOrchestrationStage[],
  coordinator: OrchestrationBotCandidate | undefined,
  synthesize: boolean
): BotGroupOrchestrationStage[] {
  if (!synthesize || !coordinator || stages.length === 0) {
    return [...stages]
  }
  return [
    ...stages,
    {
      id: 'stage-synthesize',
      title: '',
      kind: 'synthesize',
      status: 'pending',
      tasks: [
        {
          botId: coordinator.id,
          botName: coordinator.name,
          instruction:
            'Synthesize the outputs from all completed stages into one clear, actionable final response for the owner.',
          status: 'pending'
        }
      ]
    }
  ]
}

/** Sequential relay stages: one bot per stage in roster order (covers every selected member). */
export function buildSequentialOrchestrationStages(
  candidates: readonly OrchestrationBotCandidate[]
): BotGroupOrchestrationStage[] {
  return candidates.map((candidate, index) => ({
    id: `stage-${index + 1}`,
    title: trimText(candidate.name, BOT_GROUP_ORCHESTRATION_TITLE_MAX),
    kind: 'workers' as const,
    status: 'pending' as const,
    tasks: [
      {
        botId: candidate.id,
        botName: candidate.name,
        instruction:
          index === 0
            ? 'Provide the initial response from your specialty.'
            : 'Build on the previous members’ responses from your specialty without repeating what is already settled.',
        status: 'pending' as const
      }
    ]
  }))
}

/** Fallback stages when the coordinator reply omitted a valid `orca-plan` block. */
export function buildFallbackOrchestrationStages(params: {
  replyText: string
  prose?: string
  linkData?: readonly (readonly [number, number])[]
  group: Parameters<typeof botGroupReplyMentions>[1]
  coordinatorId: string
  workers: readonly OrchestrationBotCandidate[]
}): {
  stages: BotGroupOrchestrationStage[]
  summaryCode: Extract<BotGroupOrchestrationReasonCode, 'fallbackMentioned' | 'fallbackSequential'>
} {
  const { replyText, prose, linkData, group, coordinatorId, workers } = params
  const mentioned = botGroupReplyMentions(
    prose ?? replyText,
    group,
    workers,
    coordinatorId,
    linkData
  )
  const mentionedWorkers = mentioned
    .map(({ id }) => workers.find((worker) => worker.id === id))
    .filter((worker): worker is OrchestrationBotCandidate => worker !== undefined)
  if (mentionedWorkers.length > 0) {
    return {
      summaryCode: 'fallbackMentioned',
      stages: [
        {
          id: 'stage-1',
          title: trimText(
            mentionedWorkers.map((worker) => worker.name).join(', '),
            BOT_GROUP_ORCHESTRATION_TITLE_MAX
          ),
          kind: 'workers',
          status: 'pending',
          tasks: mentionedWorkers.map((worker) => ({
            botId: worker.id,
            botName: worker.name,
            instruction:
              'Respond to the owner request and the coordinator’s note from your specialty.',
            status: 'pending'
          }))
        }
      ]
    }
  }
  return {
    summaryCode: 'fallbackSequential',
    stages: buildSequentialOrchestrationStages(workers)
  }
}

/** Prompt directive injected for Phase 0 when the coordinator plans a multi-bot DAG. */
export function buildCoordinatorPlanDirective(params: {
  coordinatorName: string
  workers: readonly OrchestrationBotCandidate[]
  defaultSynthesize: boolean
}): string {
  const { coordinatorName, workers, defaultSynthesize } = params
  const roster = workers
    .map((worker) => {
      const details = [worker.agent, worker.specialty].filter(Boolean).join(' — ')
      return `- ${worker.name}${details ? ` (${details})` : ''}`
    })
    .join('\n')
  return [
    `[GROUP ORCHESTRATION — COORDINATOR PLANNING PHASE]`,
    `You (${coordinatorName}) are acting as the Coordinator for this broadcast request. Do NOT expect other bots to run until your plan is parsed.`,
    `Available member bots you can orchestrate (use exact names):`,
    roster,
    `How the Stage-DAG engine executes your plan:`,
    `- Tasks placed in the SAME stage run in PARALLEL.`,
    `- Separate stages run SEQUENTIALLY: every bot in stage N+1 automatically receives the completed replies from stages 1..N.`,
    `- If you can answer the request completely on your own without waking other bots, answer directly and output \`"stages": []\`.`,
    `- Keep stages concise (at most ${BOT_GROUP_ORCHESTRATION_MAX_STAGES} stages). Do NOT include yourself (${coordinatorName}) inside worker stages; set \`"synthesize": true\` if you want a final synthesis turn after worker stages complete (default: ${String(defaultSynthesize)}).`,
    `- End your message with ONE fenced \`orca-plan\` JSON block matching this schema:`,
    '```orca-plan',
    '{',
    '  "summary": "Short one-line overview of the orchestration plan",',
    '  "synthesize": true,',
    '  "stages": [',
    '    {',
    '      "title": "Stage title",',
    '      "tasks": [',
    '        { "bot": "ExactBotName", "instruction": "Concrete subtask for this bot" }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '```'
  ].join('\n')
}

/** Prompt directive injected for a worker bot executing a scheduled stage task. */
export function buildWorkerTaskDirective(params: {
  step: BotGroupOrchestrationStep
  coordinatorName?: string
  parallelPeers: readonly string[]
}): string {
  const { step, coordinatorName, parallelPeers } = params
  const parallelNote =
    parallelPeers.length > 0
      ? `Running in PARALLEL with: ${parallelPeers.join(', ')}. Focus strictly on your assigned scope.`
      : 'Running sequentially in this stage. Build directly on prior replies in room history.'
  const lines = [
    `[GROUP ORCHESTRATION — STAGE ${step.stageIndex + 1}/${step.stageCount}: ${step.stageTitle}]`,
    coordinatorName ? `Assigned by Coordinator ${coordinatorName}. ${parallelNote}` : parallelNote,
    step.instruction ? `Your assigned subtask:\n${step.instruction}` : null,
    `Automatic @Name hand-offs are paused while orchestration is active; return your result directly so the orchestrator can advance the next stage.`
  ].filter((line): line is string => Boolean(line))
  return lines.join('\n')
}

/** Prompt directive injected for the coordinator's final synthesis turn. */
export function buildSynthesisDirective(params: {
  coordinatorName: string
  run: Pick<BotGroupOrchestrationRun, 'stages' | 'summary'>
}): string {
  const { coordinatorName, run } = params
  const workerStages = run.stages.filter((stage) => stage.kind === 'workers')
  const stageReport = workerStages
    .map((stage, index) => {
      const taskSummary = stage.tasks
        .map((task) => `${task.botName}: ${task.status}${task.error ? ` (${task.error})` : ''}`)
        .join(', ')
      return `- Stage ${index + 1} (${stage.title}): ${taskSummary}`
    })
    .join('\n')
  return [
    `[GROUP ORCHESTRATION — FINAL SYNTHESIS PHASE]`,
    `You (${coordinatorName}) are closing this orchestrated request. All worker stages have settled:`,
    stageReport,
    `Review the completed worker replies in room history above and provide one coherent, concise final answer for the owner. Explicitly call out any failed or skipped step if it affects completeness. Do not output another \`orca-plan\` block.`
  ].join('\n')
}
