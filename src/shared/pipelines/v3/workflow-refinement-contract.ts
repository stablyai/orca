import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import {
  WorkflowAuthorQuestions,
  WorkflowComponentProposal,
  type WorkflowAuthorSelection
} from './workflow-authoring-contract'
import { WorkflowJsonText, WorkflowOperationStage, workflowId } from './workflow-contract'

export const WorkflowRefinementInput = lazyZodSchema(() =>
  z.strictObject({
    target: z.strictObject({ kind: z.enum(['proposal', 'stage']), id: workflowId }),
    document: WorkflowJsonText,
    context: z.string().max(8000).optional()
  })
)

const ProposalPatch = WorkflowComponentProposal.pick({
  description: true,
  implementation: true,
  settings: true,
  dependencies: true,
  questions: true,
  inputSchema: true,
  outputSchema: true
}).partial()

const StagePatch = ProposalPatch.pick({
  implementation: true,
  settings: true,
  questions: true
}).extend(
  WorkflowOperationStage.pick({ inputSchema: true, outputSchema: true, inputs: true }).partial()
    .shape
)

export const WorkflowRefinementReply = lazyZodSchema(() =>
  z.strictObject({
    summary: z.string().trim().min(1).max(1000),
    questions: WorkflowAuthorQuestions,
    change: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('proposal'), fields: ProposalPatch }),
        z.strictObject({ kind: z.literal('stage'), fields: StagePatch })
      ])
      .nullable()
  })
)

export type WorkflowRefinementInput = z.infer<typeof WorkflowRefinementInput>
export type WorkflowRefinementReply = z.infer<typeof WorkflowRefinementReply>
export type WorkflowRefinementResult = WorkflowRefinementReply & {
  status: 'refinement'
  contractVersion: 3
  author: WorkflowAuthorSelection
}
