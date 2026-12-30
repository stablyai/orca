import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { AGENT_PERMISSION_CHOICES } from '../../agent-launch/permissions/tui-agent-permission-choice'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import {
  CUSTOM_TERMINAL_PROMPT_MODES,
  CustomTerminalAgentIdSchema
} from '../../agent-launch/catalog/custom-terminal-agent'

const Agent = lazyZodSchema(() =>
  z.custom<TuiAgent>((value) => typeof value === 'string' && isTuiAgent(value))
)
const Value = lazyZodSchema(() =>
  z
    .string()
    .max(8 * 1024)
    .refine((value) => !value.includes('\0'), 'Invalid value')
)
const ChoiceValue = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine((value) => !value.includes('\0'))
)
export const OptionKey = lazyZodSchema(() =>
  ChoiceValue.refine(
    (key) =>
      !['__proto__', 'constructor', 'prototype', 'agentId', 'model', 'permissionMode'].includes(key)
  )
)
export const ChoicePatch = lazyZodSchema(() =>
  z
    .object({
      model: ChoiceValue.nullable().optional(),
      options: z
        .record(OptionKey, ChoiceValue.nullable())
        .refine((value) => Object.keys(value).length <= 32)
        .optional(),
      permissionMode: z.enum([...AGENT_PERMISSION_CHOICES, 'default']).optional()
    })
    .strict()
)
const Name = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Invalid variable name')
)
const CustomId = CustomTerminalAgentIdSchema
const CustomLabel = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((v) => !/[\0\r\n]/.test(v))
)
const CustomCommand = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .refine((v) => !/[\0\r\n]/.test(v))
)
const CustomArgs = lazyZodSchema(() =>
  z
    .string()
    .max(4096)
    .refine((v) => !v.includes('\0'))
)
const CustomEnvName = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .refine((v) => !/^ORCA_/i.test(v), 'ORCA_ variable names are reserved')
    // zod records silently drop __proto__; refuse it explicitly instead of dropping it.
    .refine((v) => v !== '__proto__', '__proto__ is not allowed')
)
const CustomEnvValue = lazyZodSchema(() =>
  z
    .string()
    .max(4096)
    .refine((v) => !v.includes('\0'))
)
const CustomEnvPatch = lazyZodSchema(() =>
  z
    .unknown()
    // Check raw input before z.record's plain-object copy drops __proto__.
    .refine(
      (v) => !(typeof v === 'object' && v !== null && Object.hasOwn(v, '__proto__')),
      '__proto__ is not allowed'
    )
    .pipe(z.record(CustomEnvName, z.union([CustomEnvValue, z.null()])))
    .refine((v) => Object.keys(v).length <= 32)
)
const CustomPromptMode = lazyZodSchema(() => z.enum(CUSTOM_TERMINAL_PROMPT_MODES))

export const AgentLaunchSettingsMutation = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('default'),
        agent: z.union([Agent, z.literal('blank'), z.null()]),
        setupOnly: z.boolean().optional()
      })
      .strict(),
    z.object({ type: z.literal('availability'), agent: Agent, enabled: z.boolean() }).strict(),
    z
      .object({
        type: z.literal('permissions'),
        mode: z.enum(['manual', 'yolo', 'auto']),
        agent: Agent.optional(),
        exceptAuto: z.literal(true).optional(),
        syncNativeChat: z.literal(true).optional()
      })
      .strict(),
    z
      .object({
        type: z.literal('permission'),
        choice: z.enum([...AGENT_PERMISSION_CHOICES, 'default']),
        agent: Agent.optional(),
        withoutAuto: z.literal(true).optional()
      })
      .strict(),
    // A new permission choice value needs seed.v2: an unknown choice rejects the whole seed on older hosts.
    z
      .object({
        type: z.literal('seed-permission'),
        choice: z.enum(AGENT_PERMISSION_CHOICES),
        // Agents this host doesn't know are dropped by the host, not refused.
        overrides: z
          .record(z.string().max(64), z.enum(AGENT_PERMISSION_CHOICES))
          .refine((value) => Object.keys(value).length <= 128)
      })
      .strict(),
    z
      .object({
        type: z.literal('launch-choices'),
        agent: Agent,
        patch: ChoicePatch.optional(),
        userArgs: Value.optional()
      })
      .strict()
      .refine((value) => value.patch !== undefined || value.userArgs !== undefined),
    z.object({ type: z.literal('command'), agent: Agent, value: Value }).strict(),
    z.object({ type: z.literal('arguments'), agent: Agent, value: Value }).strict(),
    z.object({ type: z.literal('user-arguments'), agent: Agent, value: Value }).strict(),
    z
      .object({ type: z.literal('environment-set'), agent: Agent, name: Name, value: Value })
      .strict(),
    z.object({ type: z.literal('environment-remove'), agent: Agent, name: Name }).strict(),
    z
      .object({
        type: z.literal('custom-terminal-agent-upsert'),
        agent: z
          .object({
            id: CustomId,
            label: CustomLabel,
            command: CustomCommand,
            args: CustomArgs.optional(),
            promptInjectionMode: CustomPromptMode,
            env: CustomEnvPatch.optional()
          })
          .strict()
      })
      .strict(),
    z.object({ type: z.literal('custom-terminal-agent-remove'), id: CustomId }).strict()
  ])
)
