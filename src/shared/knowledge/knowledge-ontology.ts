import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

const name = lazyZodSchema(() => z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/))
const names = lazyZodSchema(() => z.array(name).max(100))
const directory = lazyZodSchema(() =>
  z
    .string()
    .max(100)
    .regex(/^(?:[a-z][a-z0-9_-]*\/)+$/)
)

export const knowledgeDefinitionSchema = lazyZodSchema(() =>
  z.strictObject({
    name,
    kind: z.enum(['page', 'relationship']),
    label: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
    directory,
    primitive: z.enum(['entity', 'media', 'temporal', 'annotation', 'concept']).optional(),
    aliases: z.array(z.string().min(1).max(100)).max(100).optional(),
    path_prefixes: z.array(directory).max(100).optional(),
    fields: z
      .array(
        z.strictObject({
          name,
          label: z.string().max(200).optional(),
          type: z.enum(['string', 'number', 'boolean', 'string[]']),
          required: z.boolean().optional(),
          values: z.array(z.string()).max(100).optional()
        })
      )
      .max(50)
      .default([]),
    from_types: names.optional(),
    to_types: names.optional(),
    behaviors: z.strictObject({ extractable: z.boolean(), expert_routing: z.boolean() }).optional()
  })
)

export const knowledgeOntologySchema = lazyZodSchema(() =>
  z.strictObject({
    format: z.literal('knowledge-ontology-v1'),
    name,
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    description: z.string().max(2000).optional(),
    extends: name.nullable().optional(),
    borrow_from: z
      .array(
        z.strictObject({
          ontology: name,
          types: names.optional(),
          relationships: names.optional()
        })
      )
      .max(20)
      .optional(),
    definitions: z.array(knowledgeDefinitionSchema).max(100)
  })
)

export type KnowledgeDefinition = z.infer<typeof knowledgeDefinitionSchema>
export type KnowledgeOntologyManifest = z.infer<typeof knowledgeOntologySchema>
export type KnowledgeOntologySource = {
  path: string
  raw: string
  manifest: KnowledgeOntologyManifest | null
}
export type KnowledgeOntology = {
  name: string
  version: string
  fingerprint: string
  chain: string[]
  definitions: KnowledgeDefinition[]
}
