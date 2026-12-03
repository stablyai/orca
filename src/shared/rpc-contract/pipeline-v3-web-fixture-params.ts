import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import { OperationId, OperationPin } from '../pipelines/v3/pipeline-operation-manifest'
import { PipelineResourceId } from '../pipelines/v3/pipeline-v3-target'
import {
  PipelineWebFixtureCapability,
  PipelineWebFixtureOutcome,
  PipelineWebFixtureReport,
  PipelineWebFixtureScenario
} from '../pipelines/v3/pipeline-web-fixture'

export const PIPELINE_WEB_FIXTURE_METHODS = {
  describe: 'pipeline.v3.webFixture.describe',
  run: 'pipeline.v3.webFixture.run',
  report: 'pipeline.v3.webFixture.report'
} as const

export const PipelineWebFixtureEnvelope = lazyZodSchema(() =>
  z.strictObject({
    codec: z.literal('canonical-json@1'),
    jsonText: z.string()
  })
)

export const PipelineWebFixtureScope = lazyZodSchema(() =>
  z.strictObject({
    projectId: OperationId,
    workspaceId: PipelineResourceId,
    expectedInstanceId: OperationId,
    expectedHostId: OperationId
  })
)

export const PipelineWebFixtureRunParams = PipelineWebFixtureScope.extend({
  recipeVersion: lazyZodSchema(() => z.literal(1)),
  expectedRuntimeId: OperationId,
  operation: OperationPin,
  requestId: OperationId,
  scenario: PipelineWebFixtureScenario
})
export type PipelineWebFixtureRunParams = z.infer<typeof PipelineWebFixtureRunParams>

export const PipelineWebFixtureReportParams = PipelineWebFixtureScope.extend({ runId: OperationId })

export const PipelineWebFixtureDescribeResult = lazyZodSchema(() =>
  z.strictObject({
    apiVersion: z.literal(3),
    recipeVersion: z.literal(1),
    hostId: OperationId,
    runtimeId: OperationId,
    operation: OperationPin.optional(),
    prerequisites: z.array(z.string()),
    capabilities: z.array(PipelineWebFixtureCapability)
  })
)

export const PipelineWebFixtureRunResult = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('report'), report: PipelineWebFixtureReport }),
    z.strictObject({
      type: z.literal('refused'),
      runId: OperationId.optional(),
      outcome: PipelineWebFixtureOutcome
    })
  ])
)

export const PipelineWebFixtureReadResult = lazyZodSchema(() =>
  z.strictObject({
    report: PipelineWebFixtureReport.nullable()
  })
)
