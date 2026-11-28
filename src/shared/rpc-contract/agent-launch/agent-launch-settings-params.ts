import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { AGENT_PERMISSION_CHOICES } from '../../agent-launch/permissions/tui-agent-permission-choice'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import {
  isCodexExternalAppServerSocket,
  isOpenCodeExternalServerUrl
} from '../../agent-launch/choices/external-agent-server-settings'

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
const CodexAppServerSocket = lazyZodSchema(() =>
  Value.refine(isCodexExternalAppServerSocket, 'Invalid Codex app-server Unix socket')
)
const OpenCodeServerUrl = lazyZodSchema(() =>
  Value.refine(isOpenCodeExternalServerUrl, 'Invalid OpenCode server URL')
)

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
        type: z.literal('codex-external-app-server'),
        value: CodexAppServerSocket.nullable()
      })
      .strict(),
    z
      .object({
        type: z.literal('opencode-external-server'),
        value: OpenCodeServerUrl.nullable()
      })
      .strict(),
    z
      .object({
        type: z.literal('seed-external-agent-servers'),
        codexExternalAppServerSocket: CodexAppServerSocket.optional(),
        openCodeExternalServerUrl: OpenCodeServerUrl.optional(),
        previousOpenCodeExternalServerUrl: OpenCodeServerUrl.optional()
      })
      .strict()
      .refine(
        (value) =>
          value.openCodeExternalServerUrl !== undefined ||
          (value.codexExternalAppServerSocket !== undefined &&
            value.previousOpenCodeExternalServerUrl === undefined)
      )
  ])
)
