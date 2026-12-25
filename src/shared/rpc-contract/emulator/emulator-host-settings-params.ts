import { ANDROID_GPU_MODES } from '../../emulator/emulator-boot-settings'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
const identifier = lazyZodSchema(() => z.string().min(1).max(4096))
export const EmulatorRuleChange = lazyZodSchema(() =>
  z.strictObject({
    device: identifier.refine((key) => !['__proto__', 'constructor', 'prototype'].includes(key)),
    rule: z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('hidden') }),
        z.object({ mode: z.literal('paired') }),
        z.object({ mode: z.literal('projects'), projects: z.array(identifier).max(1024) }),
        z.object({
          mode: z.literal('workspaces'),
          workspaces: z.array(z.object({ peer: identifier, workspace: identifier })).max(1024)
        })
      ])
      .nullable()
  })
)
export const EmulatorHostUpdate = lazyZodSchema(() =>
  z.strictObject({
    discoverPairedEmulators: z.boolean().optional(),
    autoShareProjectEmulators: z.boolean().optional(),
    mobileEmulatorEnabled: z.boolean().optional(),
    mobileEmulatorOpeningMode: z.enum(['last-used', 'ask', 'specific']).optional(),
    mobileEmulatorDefaultDeviceUdid: identifier.nullable().optional(),
    mobileEmulatorAndroidGpu: z.enum(ANDROID_GPU_MODES).optional(),
    mobileEmulatorAndroidClipboardSync: z.boolean().optional()
  })
)
