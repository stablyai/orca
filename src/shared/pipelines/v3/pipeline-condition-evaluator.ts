import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import type { PipelineCondition, PipelineEdge } from './pipeline-conditions'

export const PipelineTestedEdge = lazyZodSchema(() =>
  z.strictObject({
    edgeId: z.string(),
    disposition: z.enum(['unconditional', 'matched', 'false', 'missing', 'invalid_operand'])
  })
)
export type PipelineTestedEdge = z.infer<typeof PipelineTestedEdge>

type AcceptedOutput = Readonly<Record<string, unknown>>
type RoutingEvent = { state: 'accepted'; output: AcceptedOutput } | { state: 'failed' }

export type PipelineEdgeEvaluation = {
  tested: PipelineTestedEdge[]
  result:
    | { kind: 'edge'; edge: PipelineEdge }
    | { kind: 'failed' }
    | { kind: 'hold'; reason: 'missing' | 'invalid_operand' | 'no_edge'; edgeId: string | null }
}

function testCondition(
  condition: PipelineCondition,
  output: AcceptedOutput | undefined
): PipelineTestedEdge['disposition'] {
  if (output === undefined) {
    return 'invalid_operand'
  }
  const { key } = condition
  const present = Object.hasOwn(output, key)
  if (condition.op === 'present') {
    return present ? 'matched' : 'false'
  }
  if (!present) {
    return 'missing'
  }
  const operand = output[key]
  if (condition.op === 'ge') {
    if (typeof operand !== 'number' || !Number.isSafeInteger(operand)) {
      return 'invalid_operand'
    }
    return operand >= condition.value ? 'matched' : 'false'
  }
  if (
    operand !== null &&
    typeof operand !== 'string' &&
    typeof operand !== 'boolean' &&
    !Number.isSafeInteger(operand)
  ) {
    return 'invalid_operand'
  }
  return operand === condition.value ? 'matched' : 'false'
}

export function evaluatePipelineEdges(
  edges: readonly PipelineEdge[],
  event: RoutingEvent
): PipelineEdgeEvaluation {
  const tested: PipelineTestedEdge[] = []
  for (const edge of edges) {
    if (edge.on !== event.state) {
      continue
    }
    const disposition = edge.when
      ? testCondition(edge.when, event.state === 'accepted' ? event.output : undefined)
      : 'unconditional'
    tested.push({ edgeId: edge.id, disposition })
    if (disposition === 'matched' || disposition === 'unconditional') {
      return { tested, result: { kind: 'edge', edge } }
    }
    if (disposition === 'missing' || disposition === 'invalid_operand') {
      return { tested, result: { kind: 'hold', reason: disposition, edgeId: edge.id } }
    }
  }
  return event.state === 'accepted'
    ? { tested, result: { kind: 'hold', reason: 'no_edge', edgeId: null } }
    : { tested, result: { kind: 'failed' } }
}
