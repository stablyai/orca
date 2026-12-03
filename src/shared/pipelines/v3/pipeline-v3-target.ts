import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'

export const PipelineResourceId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value))
)

const HostId = PipelineResourceId
const ProfileId = PipelineResourceId
const RunWorkspace = { selector: lazyZodSchema(() => z.literal('runWorkspace')) }
const ExtensionId = lazyZodSchema(() => z.string().regex(/^[a-p]{32}$/))

export const PipelineTargetSelector = lazyZodSchema(() =>
  z.discriminatedUnion('namespace', [
    z.strictObject({ namespace: z.literal('git.index'), ...RunWorkspace }),
    z.strictObject({ namespace: z.literal('workspace'), ...RunWorkspace }),
    z.strictObject({ namespace: z.literal('fixture.report'), ...RunWorkspace }),
    z.strictObject({
      namespace: z.literal('browser.extension.installation'),
      selector: z.literal('hostExtension'),
      extensionId: ExtensionId
    }),
    z.strictObject({
      namespace: z.literal('browser.extension.enablement'),
      selector: z.literal('profileExtension'),
      profileId: ProfileId,
      extensionId: ExtensionId
    }),
    z.strictObject({
      namespace: z.literal('desktop.window'),
      selector: z.literal('window'),
      windowId: PipelineResourceId
    }),
    z.strictObject({
      namespace: z.literal('mobile.device'),
      selector: z.literal('device'),
      platform: z.enum(['ios', 'android']),
      deviceId: PipelineResourceId
    }),
    z.strictObject({
      namespace: z.literal('process'),
      selector: z.literal('process'),
      pid: z.number().int().positive()
    })
  ])
)
export type PipelineTargetSelector = z.infer<typeof PipelineTargetSelector>

export const TargetIdentity = lazyZodSchema(() =>
  z.strictObject({
    instanceId: PipelineResourceId,
    incarnation: PipelineResourceId
  })
)
export type TargetIdentity = z.infer<typeof TargetIdentity>

export const TargetExpectation = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('absent') }),
    TargetIdentity.extend({ kind: z.literal('existing') })
  ])
)
export type TargetExpectation = z.infer<typeof TargetExpectation>

export function sameTargetExpectation(left: TargetExpectation, right: TargetExpectation): boolean {
  return left.kind === 'absent'
    ? right.kind === 'absent'
    : right.kind === 'existing' &&
        left.instanceId === right.instanceId &&
        left.incarnation === right.incarnation
}

const Target = { hostId: HostId, expected: TargetExpectation }

export const TargetPin = lazyZodSchema(() =>
  z.discriminatedUnion('namespace', [
    z.strictObject({
      ...Target,
      namespace: z.literal('git.index'),
      slot: z.strictObject({ indexKey: PipelineResourceId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('workspace'),
      slot: z.strictObject({ workspaceId: PipelineResourceId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('fixture.report'),
      slot: z.strictObject({ workspaceInstanceId: PipelineResourceId, key: PipelineResourceId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('browser.extension.installation'),
      slot: z.strictObject({ extensionId: ExtensionId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('browser.extension.enablement'),
      slot: z.strictObject({ profileId: ProfileId, extensionId: ExtensionId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('desktop.window'),
      slot: z.strictObject({ windowId: PipelineResourceId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('mobile.device'),
      slot: z.strictObject({ platform: z.enum(['ios', 'android']), deviceId: PipelineResourceId })
    }),
    z.strictObject({
      ...Target,
      namespace: z.literal('process'),
      slot: z.strictObject({ pid: z.number().int().positive() })
    })
  ])
)
export type TargetPin = z.infer<typeof TargetPin>

// Order and expected incarnation must not change the conflict domain.
export function targetSlotKey(target: TargetPin): string {
  const canonical = TargetPin.parse(target)
  return JSON.stringify([canonical.hostId, canonical.namespace, canonical.slot])
}
