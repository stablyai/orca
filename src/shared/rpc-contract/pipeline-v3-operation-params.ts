import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import {
  OperationId,
  OperationManifest,
  OperationRevision
} from '../pipelines/v3/pipeline-operation-manifest'
import { OperationScope, PublicOperationReceipt } from '../pipelines/v3/pipeline-operation-receipts'

export const PipelineOperationDiscoveryParams = lazyZodSchema(() =>
  z.strictObject({
    hostId: OperationId,
    projectId: OperationId,
    workspaceInstanceId: OperationId
  })
)
export const PipelineOperationReceiptParams = OperationScope
export const PipelineOperationReconcileParams = OperationScope.extend({
  expectedRunRevision: OperationRevision,
  requestId: OperationId
})
export const PIPELINE_OPERATION_CAPABILITY = { 'operation.argv': 1 } as const
export const PipelineOperationDiscoveryResult = lazyZodSchema(() =>
  z.strictObject({
    apiVersion: z.literal(3),
    capabilities: z.strictObject({ 'operation.argv': z.literal(1).optional() }),
    manifests: z.array(OperationManifest)
  })
)
export const PipelineOperationReceiptResult = lazyZodSchema(() =>
  z.strictObject({
    apiVersion: z.literal(3),
    receipt: PublicOperationReceipt.nullable()
  })
)

export const PIPELINE_OPERATION_METHOD = {
  list: 'pipeline.v3.operation.list',
  receipt: 'pipeline.v3.operation.receipt',
  reconcile: 'pipeline.v3.operation.reconcile'
} as const
