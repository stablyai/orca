// A2UI v1.0 dynamic values: data bindings, the basic catalog's function calls, child lists and
// actions, mirroring the spec's common_types.json and basic catalog functions.

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isOrcaUiRegexSafe } from './orca-ui-format'

export type OrcaUiReturnKind = 'string' | 'number' | 'boolean' | 'validationResult' | 'void'

export const UAX31_KEY = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u

const isUri = (value: string): boolean => /^[A-Za-z][A-Za-z0-9+.-]*:[^\s]*$/.test(value)

type FunctionSpec = { returns: OrcaUiReturnKind; args: z.ZodType | null; argsOptional?: true }

const valueArg = lazyZodSchema(() => z.strictObject({ value: DynamicValue }))
const stringValueArg = lazyZodSchema(() => z.strictObject({ value: DynamicString }))
const booleanList = lazyZodSchema(() => z.strictObject({ values: z.array(DynamicBoolean).min(2) }))

const FUNCTIONS: Record<string, FunctionSpec> = {
  required: { returns: 'validationResult', args: valueArg },
  regex: {
    returns: 'validationResult',
    args: lazyZodSchema(() =>
      z.strictObject({
        value: DynamicString,
        pattern: z
          .string()
          .max(256)
          .refine(
            isOrcaUiRegexSafe,
            'Pattern too complex to run safely: no quantified groups with alternation or quantifiers inside, at most two of * + ? {m,n}'
          )
      })
    )
  },
  length: {
    returns: 'validationResult',
    args: lazyZodSchema(() =>
      z
        .strictObject({
          value: DynamicString,
          min: z.number().int().min(0).optional(),
          max: z.number().int().min(0).optional()
        })
        .refine((args) => args.min !== undefined || args.max !== undefined, 'Set min or max')
    )
  },
  numeric: {
    returns: 'validationResult',
    args: lazyZodSchema(() =>
      z
        .strictObject({
          value: DynamicNumber,
          min: z.number().optional(),
          max: z.number().optional()
        })
        .refine((args) => args.min !== undefined || args.max !== undefined, 'Set min or max')
    )
  },
  email: { returns: 'validationResult', args: stringValueArg },
  formatString: { returns: 'string', args: stringValueArg },
  formatNumber: {
    returns: 'string',
    args: lazyZodSchema(() =>
      z.strictObject({
        value: DynamicNumber,
        decimals: DynamicNumber.optional(),
        grouping: DynamicBoolean.optional()
      })
    )
  },
  formatCurrency: {
    returns: 'string',
    args: lazyZodSchema(() =>
      z.strictObject({
        value: DynamicNumber,
        currency: DynamicString,
        decimals: DynamicNumber.optional(),
        grouping: DynamicBoolean.optional()
      })
    )
  },
  formatDate: {
    returns: 'string',
    args: lazyZodSchema(() => z.strictObject({ value: DynamicValue, format: DynamicString }))
  },
  pluralize: {
    returns: 'string',
    args: lazyZodSchema(() =>
      z.strictObject({
        value: DynamicNumber,
        zero: DynamicString.optional(),
        one: DynamicString.optional(),
        two: DynamicString.optional(),
        few: DynamicString.optional(),
        many: DynamicString.optional(),
        other: DynamicString
      })
    )
  },
  openUrl: {
    returns: 'void',
    args: lazyZodSchema(() =>
      z.strictObject({
        url: z.union([z.string().refine(isUri, 'Must be a URI'), DataBinding, FunctionCall])
      })
    )
  },
  and: { returns: 'boolean', args: booleanList },
  or: { returns: 'boolean', args: booleanList },
  not: { returns: 'boolean', args: lazyZodSchema(() => z.strictObject({ value: DynamicBoolean })) },
  // A system function: only inside a list template, and never from a catalog.
  '@index': {
    returns: 'number',
    args: lazyZodSchema(() => z.strictObject({ offset: DynamicNumber.optional() })),
    argsOptional: true
  }
}

export function orcaUiFunctionReturns(name: string): OrcaUiReturnKind | null {
  return Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name].returns : null
}

export const DataBinding = lazyZodSchema(() => z.strictObject({ '@path': z.string() }))

export const FunctionCall: z.ZodType<{ '@call': string; args?: unknown }> = lazyZodSchema(() =>
  z
    .strictObject({
      '@call': z.string(),
      args: z.unknown().optional(),
      catalogId: z.string().optional(),
      returnType: z.string().optional()
    })
    .superRefine((call, ctx) => {
      const spec = Object.hasOwn(FUNCTIONS, call['@call']) ? FUNCTIONS[call['@call']] : null
      if (!spec) {
        ctx.addIssue({
          code: 'custom',
          path: ['@call'],
          message: `Unknown function "${call['@call']}"`
        })
        return
      }
      if (call.returnType !== undefined && call.returnType !== spec.returns) {
        ctx.addIssue({
          code: 'custom',
          path: ['returnType'],
          message: `${call['@call']} returns ${spec.returns}`
        })
      }
      if (call['@call'] === '@index' && call.catalogId !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['catalogId'], message: '@index takes no catalogId' })
      }
      if (call.args === undefined) {
        if (!spec.argsOptional) {
          ctx.addIssue({ code: 'custom', path: ['args'], message: 'Required' })
        }
        return
      }
      const parsed = spec.args?.safeParse(call.args)
      for (const issue of parsed?.success === false ? parsed.error.issues : []) {
        ctx.addIssue({ code: 'custom', path: ['args', ...issue.path], message: issue.message })
      }
    })
)

const nonDirectiveObject = lazyZodSchema(() =>
  z
    .record(z.string(), z.unknown())
    .refine(
      (value) => !Object.keys(value).some((key) => /^@([^@]|$)/.test(key)),
      'Keys starting with @ are reserved'
    )
)

export const DynamicString = lazyZodSchema(() => z.union([z.string(), DataBinding, FunctionCall]))
export const DynamicNumber = lazyZodSchema(() => z.union([z.number(), DataBinding, FunctionCall]))
export const DynamicBoolean = lazyZodSchema(() => z.union([z.boolean(), DataBinding, FunctionCall]))
export const DynamicStringList = lazyZodSchema(() =>
  z.union([z.array(z.string()), DataBinding, FunctionCall])
)
export const DynamicValue = lazyZodSchema(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.unknown()),
    DataBinding,
    FunctionCall,
    nonDirectiveObject
  ])
)

export const ComponentId = lazyZodSchema(() => z.string())
export const ChildList = lazyZodSchema(() =>
  z.union([z.array(ComponentId), z.strictObject({ componentId: ComponentId, path: z.string() })])
)

export const Action = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      event: z.strictObject({
        name: z.string(),
        userMessage: DynamicString.optional(),
        context: z.record(z.string(), DynamicValue).optional()
      })
    }),
    z.strictObject({ functionCall: FunctionCall })
  ])
)
