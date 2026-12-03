import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { assertObjectSchema, dataSchemaAssignable, type DataSchema } from './data-schema'
import type { WorkflowOperationStage, WorkflowPlan } from './workflow-contract'
import { PIPELINE_JSON_MAX_BYTES } from './canonical-json'

const pinDigest = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
export const WORKFLOW_COMMAND_ARG_BYTES = 4096
const utf8 = new TextEncoder()
const argument = lazyZodSchema(() =>
  z
    .string()
    .max(WORKFLOW_COMMAND_ARG_BYTES)
    .refine(
      (value) =>
        !value.includes('\0') && utf8.encode(value).byteLength <= WORKFLOW_COMMAND_ARG_BYTES
    )
)
const workspaceFile = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(1024)
    .refine(
      (value) =>
        !/[\\:\p{Cc}]/u.test(value) &&
        value
          .split('/')
          .every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
    )
)

export const WorkflowCommandDefinition = lazyZodSchema(() =>
  z.strictObject({
    program: z.strictObject({
      path: z
        .string()
        .startsWith('/')
        .max(4096)
        .refine((value) => !/[\p{Cc}]/u.test(value)),
      sha256: pinDigest
    }),
    script: z.strictObject({ path: workspaceFile, sha256: pinDigest }).optional(),
    argv: z
      .array(z.union([argument, z.strictObject({ input: z.string().min(1).max(128) })]))
      .max(32),
    cwd: z.union([z.literal('.'), workspaceFile]),
    timeoutMs: z.number().int().positive().max(120_000),
    input: z.enum(['none', 'stdin-json']),
    result: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('exit') }),
      z.strictObject({
        kind: z.literal('json'),
        maxBytes: z.number().int().positive().max(Math.min(32_768, PIPELINE_JSON_MAX_BYTES))
      }),
      z.strictObject({
        kind: z.literal('artifact'),
        path: workspaceFile,
        maxBytes: z
          .number()
          .int()
          .positive()
          .max(4 * 1024 * 1024)
      })
    ])
  })
)

export type WorkflowCommandDefinition = z.infer<typeof WorkflowCommandDefinition>
export const WORKFLOW_COMMAND_OPERATION = 'workspace.command'
export const isWorkflowCommandRun = (id: string) => /^v3c:[0-9a-f]{48}$/.test(id)

const exitOutput: DataSchema = {
  type: 'object',
  properties: { exitCode: { type: 'integer', const: 0 } },
  required: ['exitCode'],
  additionalProperties: false
}

export function workspaceCommandFixedOutput(
  result: WorkflowCommandDefinition['result']
): DataSchema | undefined {
  if (result.kind === 'exit') {
    return exitOutput
  }
  if (result.kind === 'artifact') {
    return {
      type: 'object',
      properties: {
        path: { type: 'string', const: result.path },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
        bytes: { type: 'integer', minimum: 0, maximum: result.maxBytes }
      },
      required: ['path', 'sha256', 'bytes'],
      additionalProperties: false
    }
  }
  return undefined
}

export function validateCommandSchemas(
  plan: WorkflowPlan,
  operation: WorkflowOperationStage,
  definition: WorkflowCommandDefinition
) {
  const { properties, required } = assertObjectSchema(operation.inputSchema, plan.$defs)
  assertObjectSchema(operation.outputSchema, plan.$defs)
  const boundArgs = definition.argv.flatMap((arg) => (typeof arg === 'string' ? [] : [arg.input]))
  if (
    (boundArgs.length > 0 && !definition.script) ||
    boundArgs.some(
      (input) =>
        !required.has(input) ||
        !dataSchemaAssignable(
          properties[input],
          { type: ['string', 'integer', 'boolean', 'null'] },
          plan.$defs
        )
    ) ||
    (definition.input === 'none' && Object.keys(properties).some((key) => !boundArgs.includes(key)))
  ) {
    throw new Error(`pipeline_command_input_invalid ${operation.id}`)
  }
  const fixedOutput = workspaceCommandFixedOutput(definition.result)
  if (fixedOutput && !dataSchemaAssignable(fixedOutput, operation.outputSchema, plan.$defs)) {
    throw new Error(`pipeline_command_output_invalid ${operation.id}`)
  }
}
