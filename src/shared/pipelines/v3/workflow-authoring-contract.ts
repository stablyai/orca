import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { DataSchema } from './data-schema'
import type { PIPELINE_JSON_CODEC } from './canonical-json'
import type { WorkflowDraft } from './workflow-contract'
import type { AgentSessionOptionChoice } from '../../agent-session/agent-session-wire'
import type { AgentSessionUnavailable } from '../../agent-session/failures/agent-session-availability'
import { WorkflowCommandDefinition } from './workflow-command-definition'

const componentId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.:-]+$/)
)
const description = lazyZodSchema(() => z.string().min(1).max(4000))

const program = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[\w.+-]+$/)
)
export const WorkflowAuthorQuestions = lazyZodSchema(() =>
  z.array(z.string().trim().min(1).max(500)).max(6)
)
export const WorkflowCommandStarter = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('command'), description }),
    z.strictObject({
      kind: z.literal('argv'),
      program,
      argv: z.array(WorkflowCommandDefinition.shape.argv.element.options[0]).max(32)
    }),
    z.strictObject({
      kind: z.literal('script'),
      language: z.string().min(1).max(64),
      text: z.string().min(1).max(16000),
      program: program.optional(),
      argv: WorkflowCommandDefinition.shape.argv.optional()
    })
  ])
)
export type WorkflowCommandStarter = z.infer<typeof WorkflowCommandStarter>
export const WorkflowCommandStarterSettings = WorkflowCommandDefinition.pick({
  cwd: true,
  timeoutMs: true,
  input: true,
  result: true
}).partial()

export const WorkflowComponentProposal = lazyZodSchema(() =>
  z.strictObject({
    id: componentId,
    kind: z.literal('command'),
    title: z.string().min(1).max(120),
    description,
    afterStageId: componentId.optional(),
    beforeStageId: componentId.optional(),
    $defs: z.record(z.string().regex(/^[a-zA-Z0-9_.-]+$/), DataSchema),
    inputSchema: DataSchema,
    outputSchema: DataSchema,
    implementation: WorkflowCommandStarter,
    settings: WorkflowCommandStarterSettings.optional(),
    questions: WorkflowAuthorQuestions.optional(),
    dependencies: z.array(z.string().min(1).max(256)).max(16)
  })
)

export const WorkflowDraftAuthoring = lazyZodSchema(() =>
  z.strictObject({
    title: z.string().min(1).max(120),
    description,
    sourceDescription: description.optional(),
    proposals: z.array(WorkflowComponentProposal).max(8)
  })
)

export const WorkflowAuthorSelection = lazyZodSchema(() =>
  z.strictObject({
    agent: componentId,
    connectionId: z.string().regex(/^[a-f0-9]{64}$/),
    model: z.string().min(1).max(256),
    effort: z.string().min(1).max(128).optional()
  })
)

export type WorkflowAuthorSelection = z.infer<typeof WorkflowAuthorSelection>
export type WorkflowAuthorModel = {
  id: string
  label: string
  description?: string
  resolvedModel?: string | null
  effort:
    | { choices: AgentSessionOptionChoice[] }
    | { reason: 'transport' | 'variant' | 'unconfirmed' | 'noEfforts' }
}

export type WorkflowAuthorConnection = { agent: string } & (
  | {
      available: true
      connectionId: string
      catalog?: {
        models: WorkflowAuthorModel[]
        unavailable?: AgentSessionUnavailable
        listingInProgress?: boolean
      }
    }
  | { available: false; reason: string; message: string }
)
export type WorkflowDraftAuthoring = z.infer<typeof WorkflowDraftAuthoring>
export type WorkflowComponentProposal = z.infer<typeof WorkflowComponentProposal>
export type WorkflowAuthoringDiagnostic = {
  code: string
  message: string
  stageId?: string
  proposalId?: string
  path?: string[]
}

export type WorkflowAuthoringResult = {
  contractVersion: 3
  author: WorkflowAuthorSelection
  diagnostics: WorkflowAuthoringDiagnostic[]
} & (
  | { status: 'draft'; draft: WorkflowDraft; codec: typeof PIPELINE_JSON_CODEC; jsonText: string }
  | { status: 'proposal'; authoring: WorkflowDraftAuthoring }
)

export class WorkflowAuthoringError extends Error {
  readonly code = 'pipeline_workflow_authoring_failed'
  readonly data: { diagnostics: WorkflowAuthoringDiagnostic[] }

  constructor(diagnostic: WorkflowAuthoringDiagnostic) {
    super(diagnostic.message)
    this.data = { diagnostics: [diagnostic] }
  }
}
