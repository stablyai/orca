import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { AGENT_EFFORT_LEVEL } from '../agent-launch/choices/agent-effort-level'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import {
  isOrcaYamlFieldWithinLimit,
  MAX_ORCA_YAML_COLLECTION_ENTRIES
} from '../workspace-setup/orca-yaml-file-limit'

export const pipelineId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/)
    .refine(isOrcaYamlFieldWithinLimit, 'String exceeds orca.yaml field limits')
)

export const pipelineSchema = lazyZodSchema(() => {
  const text = z
    .string()
    .min(1)
    .refine(isOrcaYamlFieldWithinLimit, 'String exceeds orca.yaml field limits')
  const worktree = z.enum(['current', 'new-child', 'new-top-level'])
  const ids = z.array(pipelineId).max(MAX_ORCA_YAML_COLLECTION_ENTRIES)
  const attempts = z.number().int().min(1).max(10)
  const common = {
    id: pipelineId,
    name: text.optional(),
    needs: ids,
    onFailure: z
      .strictObject({ fixWith: pipelineId, rerun: ids.optional(), maxAttempts: attempts })
      .optional()
  }
  const input = z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('string'),
      required: z.boolean(),
      default: z
        .string()
        .refine(isOrcaYamlFieldWithinLimit, 'String exceeds orca.yaml field limits')
        .optional()
    }),
    z.strictObject({
      type: z.literal('number'),
      required: z.boolean(),
      default: z.number().optional()
    }),
    z.strictObject({
      type: z.literal('boolean'),
      required: z.boolean(),
      default: z.boolean().optional()
    })
  ])

  return z.strictObject({
    version: z.literal(1),
    id: pipelineId,
    name: text,
    inputs: z
      .record(pipelineId, input)
      .refine(
        (value) => Object.keys(value).length <= MAX_ORCA_YAML_COLLECTION_ENTRIES,
        'Too many inputs'
      )
      .optional(),
    limits: z
      .strictObject({
        maxSpendUsd: z.number().nonnegative().optional(),
        maxDurationMin: z.number().positive().optional()
      })
      .optional(),
    defaults: z.strictObject({ worktree }).optional(),
    stages: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({
            ...common,
            type: z.literal('agent'),
            agent: text.refine(isTuiAgent, 'Unknown agent'),
            model: text,
            effort: text.regex(AGENT_EFFORT_LEVEL, 'Invalid effort level'),
            permission: z.enum(['own', 'ask', 'accept-edits', 'auto', 'full-access']),
            skill: text.optional(),
            account: text.optional(),
            worktree,
            prompt: text,
            output: text.optional(),
            review: z
              .strictObject({
                independence: z.enum(['fresh-session', 'different-agent', 'same-session'])
              })
              .optional()
          }),
          z.strictObject({
            ...common,
            type: z.literal('command'),
            run: text,
            timeoutMin: z.number().positive(),
            cwd: text
              .refine(
                (value) =>
                  !/^(?:[\\/]|[a-zA-Z]:)/.test(value) &&
                  !value.split(/[\\/]/).includes('..') &&
                  !value.includes('\0'),
                'cwd must stay relative to the worktree'
              )
              .optional()
          }),
          z.strictObject({
            ...common,
            type: z.literal('gate'),
            auto: z.array(text).max(MAX_ORCA_YAML_COLLECTION_ENTRIES),
            manual: z.strictObject({ when: z.enum(['always', 'auto-failed', 'never']) })
          }),
          z.discriminatedUnion('action', [
            z.strictObject({
              ...common,
              type: z.literal('action'),
              action: z.literal('open-pr'),
              with: z.strictObject({
                draft: z.boolean(),
                title: text.optional(),
                body: text.optional()
              })
            }),
            z.strictObject({
              ...common,
              type: z.literal('action'),
              action: z.literal('watch-pr'),
              with: z.strictObject({
                fixChecks: z.boolean(),
                fixComments: z.boolean(),
                maxAttempts: attempts
              })
            })
          ])
        ])
      )
      .min(1)
      .max(MAX_ORCA_YAML_COLLECTION_ENTRIES),
    triggers: z
      .array(
        z.union([
          z.literal('manual'),
          z.strictObject({ on: z.literal('agent-finished'), startAt: pipelineId })
        ])
      )
      .max(MAX_ORCA_YAML_COLLECTION_ENTRIES)
      .optional()
  })
})

export type PipelineDefinition = z.infer<typeof pipelineSchema>
export type PipelineDiagnostic = { path: string; message: string }
export type PipelineValidation =
  | { valid: true; pipeline: PipelineDefinition; hash: string; diagnostics: [] }
  | { valid: false; diagnostics: PipelineDiagnostic[] }
export type SavedPipeline = { content: string }
