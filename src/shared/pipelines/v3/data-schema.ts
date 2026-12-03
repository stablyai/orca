import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { encodePipelineJson, pipelineJsonObject, type PipelineJson } from './canonical-json'

const kind = lazyZodSchema(() =>
  z.enum(['object', 'array', 'string', 'integer', 'boolean', 'null'])
)
const count = lazyZodSchema(() => z.number().int().nonnegative())
const integer = lazyZodSchema(() => z.number().int())
const schemaValue: z.ZodType<PipelineJson> = lazyZodSchema(() => z.json())
const refPrefix = '#/$defs/'

type InlineSchema = {
  type?: z.infer<typeof kind> | z.infer<typeof kind>[]
  properties?: Record<string, DataSchema>
  required?: string[]
  additionalProperties?: false
  items?: DataSchema
  minItems?: number
  maxItems?: number
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  enum?: PipelineJson[]
  const?: PipelineJson
}
export type DataSchema = InlineSchema | { $ref: string }
export const DataSchema: z.ZodType<DataSchema> = z.lazy(() =>
  z.union([
    z.strictObject({ $ref: z.string().regex(/^#\/\$defs\/[a-zA-Z0-9_.-]+$/) }),
    z.strictObject({
      type: z.union([kind, z.array(kind).min(1).max(6)]).optional(),
      properties: z.record(z.string(), DataSchema).optional(),
      required: z.array(z.string()).optional(),
      additionalProperties: z.literal(false).optional(),
      items: DataSchema.optional(),
      minItems: count.optional(),
      maxItems: count.optional(),
      minLength: count.optional(),
      maxLength: count.optional(),
      minimum: integer.optional(),
      maximum: integer.optional(),
      enum: z.array(schemaValue).min(1).optional(),
      const: schemaValue.optional()
    })
  ])
)

export type DataDefinitions = Record<string, DataSchema>

function resolveRef(ref: string, definitions: DataDefinitions): DataSchema {
  const id = ref.slice(refPrefix.length)
  if (!Object.hasOwn(definitions, id)) {
    throw new Error(`pipeline_schema_ref_missing ${ref}`)
  }
  return definitions[id]
}

export function resolveDataSchema(schema: DataSchema, definitions: DataDefinitions): InlineSchema {
  let current = schema
  const refs = new Set<string>()
  while ('$ref' in current) {
    if (refs.has(current.$ref)) {
      throw new Error(`pipeline_schema_ref_cycle ${current.$ref}`)
    }
    refs.add(current.$ref)
    current = resolveRef(current.$ref, definitions)
  }
  return current
}

export function createDataSchemaValidator(definitions: DataDefinitions) {
  const checked = new Set<DataSchema>()
  const active = new Set<DataSchema>()
  const visit = (schema: DataSchema): void => {
    if (checked.has(schema)) {
      return
    }
    if (active.has(schema)) {
      throw new Error('pipeline_schema_ref_cycle')
    }
    active.add(schema)
    if ('$ref' in schema) {
      visit(resolveRef(schema.$ref, definitions))
    } else {
      const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
      const required = schema.required ?? []
      if (
        new Set(types).size !== types.length ||
        new Set(required).size !== required.length ||
        required.some((key) => !Object.hasOwn(schema.properties ?? {}, key)) ||
        ((types.length === 0 || types.includes('object')) &&
          schema.additionalProperties !== false &&
          (types.includes('object') ||
            schema.properties ||
            schema.required ||
            [...(schema.enum ?? []), schema.const].some(pipelineJsonObject))) ||
        (schema.minItems ?? 0) > (schema.maxItems ?? Infinity) ||
        (schema.minLength ?? 0) > (schema.maxLength ?? Infinity) ||
        (schema.minimum ?? -Infinity) > (schema.maximum ?? Infinity) ||
        (schema.enum && new Set(schema.enum.map(encodePipelineJson)).size !== schema.enum.length)
      ) {
        throw new Error('pipeline_schema_invalid')
      }
      for (const child of Object.values(schema.properties ?? {})) {
        visit(child)
      }
      if (schema.items) {
        visit(schema.items)
      }
    }
    active.delete(schema)
    checked.add(schema)
  }
  return visit
}

function valueKind(value: PipelineJson): z.infer<typeof kind> {
  if (value === null) {
    return 'null'
  }
  if (Array.isArray(value)) {
    return 'array'
  }
  if (typeof value === 'number') {
    return 'integer'
  }
  return typeof value === 'object' ? 'object' : typeof value === 'boolean' ? 'boolean' : 'string'
}

export function assertDataValue(
  value: PipelineJson,
  schema: DataSchema,
  definitions: DataDefinitions,
  at = '$'
): void {
  encodePipelineJson(value)
  validateDataValue(value, schema, definitions, at)
}

function validateDataValue(
  value: PipelineJson,
  schema: DataSchema,
  definitions: DataDefinitions,
  at: string
): void {
  const resolved = resolveDataSchema(schema, definitions)
  const type = valueKind(value)
  const types = Array.isArray(resolved.type) ? resolved.type : [resolved.type ?? type]
  const invalid = (path: string = at): never => {
    throw new Error(`pipeline_input_invalid ${path}`)
  }
  if (
    !types.includes(type) ||
    (Object.hasOwn(resolved, 'const') &&
      encodePipelineJson(resolved.const) !== encodePipelineJson(value)) ||
    (resolved.enum &&
      !resolved.enum.some((item) => encodePipelineJson(item) === encodePipelineJson(value)))
  ) {
    invalid()
  }
  if (pipelineJsonObject(value)) {
    for (const key of resolved.required ?? []) {
      if (!Object.hasOwn(value, key)) {
        invalid(`${at}[${JSON.stringify(key)}]`)
      }
    }
    const properties = resolved.properties ?? {}
    for (const [key, member] of Object.entries(value)) {
      const path = `${at}[${JSON.stringify(key)}]`
      if (!Object.hasOwn(properties, key)) {
        invalid(path)
      }
      validateDataValue(member, properties[key], definitions, path)
    }
  } else if (Array.isArray(value)) {
    if (value.length < (resolved.minItems ?? 0) || value.length > (resolved.maxItems ?? Infinity)) {
      invalid()
    }
    const items = resolved.items
    if (items) {
      value.forEach((item, index) => validateDataValue(item, items, definitions, `${at}[${index}]`))
    }
  } else if (typeof value === 'string') {
    const length = Array.from(value).length
    if (length < (resolved.minLength ?? 0) || length > (resolved.maxLength ?? Infinity)) {
      invalid()
    }
  } else if (typeof value === 'number') {
    if (value < (resolved.minimum ?? -Infinity) || value > (resolved.maximum ?? Infinity)) {
      invalid()
    }
  }
}

export function assertObjectSchema(schema: DataSchema, definitions: DataDefinitions) {
  const object = resolveDataSchema(schema, definitions)
  const types = Array.isArray(object.type) ? object.type : [object.type]
  if (types.length !== 1 || types[0] !== 'object' || object.additionalProperties !== false) {
    throw new Error('pipeline_schema_object_required')
  }
  return { properties: object.properties ?? {}, required: new Set(object.required ?? []) }
}

export function dataSchemaAssignable(
  source: DataSchema,
  destination: DataSchema,
  definitions: DataDefinitions
): boolean {
  const from = resolveDataSchema(source, definitions)
  const to = resolveDataSchema(destination, definitions)
  if (encodePipelineJson(from) === encodePipelineJson(to) || Object.keys(to).length === 0) {
    return true
  }
  const values = Object.hasOwn(from, 'const') && from.const !== undefined ? [from.const] : from.enum
  if (values) {
    return values.every((value) => {
      try {
        assertDataValue(value, to, definitions)
        return true
      } catch {
        return false
      }
    })
  }
  const fromTypes = Array.isArray(from.type) ? from.type : from.type && [from.type]
  const toTypes = Array.isArray(to.type) ? to.type : to.type && [to.type]
  if (
    to.enum ||
    Object.hasOwn(to, 'const') ||
    (toTypes && (!fromTypes || fromTypes.some((type) => !toTypes.includes(type))))
  ) {
    return false
  }
  if (
    (from.minimum ?? -Infinity) < (to.minimum ?? -Infinity) ||
    (from.maximum ?? Infinity) > (to.maximum ?? Infinity) ||
    (from.minLength ?? 0) < (to.minLength ?? 0) ||
    (from.maxLength ?? Infinity) > (to.maxLength ?? Infinity) ||
    (from.minItems ?? 0) < (to.minItems ?? 0) ||
    (from.maxItems ?? Infinity) > (to.maxItems ?? Infinity)
  ) {
    return false
  }
  if (to.items && (!from.items || !dataSchemaAssignable(from.items, to.items, definitions))) {
    return false
  }
  const properties = to.properties ?? {}
  return (
    to.additionalProperties !== false ||
    (from.additionalProperties === false &&
      (to.required ?? []).every((key) => from.required?.includes(key)) &&
      Object.entries(from.properties ?? {}).every(
        ([key, field]) =>
          Object.hasOwn(properties, key) &&
          dataSchemaAssignable(field, properties[key], definitions)
      ))
  )
}
