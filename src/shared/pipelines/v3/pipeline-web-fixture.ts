import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { OperationPin } from './pipeline-operation-manifest'
import { PipelineResourceId, TargetIdentity } from './pipeline-v3-target'

export const PIPELINE_WEB_FIXTURE = 'fixture.web-app'
export const PIPELINE_WEB_FIXTURE_VERSION = 1 as const
export const PIPELINE_WEB_FIXTURE_PROCESS_TIMEOUT_MS = 45_000
export const PIPELINE_WEB_FIXTURE_VIEWPORT = { width: 960, height: 640 } as const
export const PIPELINE_WEB_FIXTURE_PREREQUISITES = [
  'local-posix-host',
  'reviewed-node-vite-playwright-chromium-installation',
  'disposable-folder-and-chromium-profile',
  'loopback-http-and-cdp',
  'fixture.report.write-grant',
  'fixture.report.cleanup-grant'
] as const

export const PipelineWebFixtureScenario = lazyZodSchema(() =>
  z.enum(['pass', 'assertion-fail', 'stale-build', 'build-fail'])
)
const identifier = lazyZodSchema(() => z.string().min(1).max(192))
const workspaceIdentifier = lazyZodSchema(() => z.string().min(1).max(512))
const digest = lazyZodSchema(() => z.string().length(64))
const viewport = lazyZodSchema(() =>
  z.strictObject({
    width: z.literal(PIPELINE_WEB_FIXTURE_VIEWPORT.width),
    height: z.literal(PIPELINE_WEB_FIXTURE_VIEWPORT.height)
  })
)

export const PipelineWebFixtureInput = lazyZodSchema(() =>
  z.strictObject({
    recipeVersion: z.literal(PIPELINE_WEB_FIXTURE_VERSION),
    reportId: identifier,
    scenario: PipelineWebFixtureScenario,
    hostInstallationId: identifier,
    runtimeId: identifier,
    workspace: z.strictObject({
      id: workspaceIdentifier,
      instanceId: workspaceIdentifier,
      incarnation: workspaceIdentifier,
      kind: z.enum(['folder', 'git'])
    }),
    viewport
  })
)
export type PipelineWebFixtureInput = z.infer<typeof PipelineWebFixtureInput>

export const PipelineWebFixtureReason = lazyZodSchema(() =>
  z.enum([
    'passed',
    'assertion_failed',
    'build_failed',
    'crash',
    'stale_build',
    'target_unverified',
    'cancelled',
    'runner_unavailable',
    'toolchain_unavailable'
  ])
)
export const PipelineWebFixtureObservations = lazyZodSchema(() =>
  z.strictObject({
    reason: PipelineWebFixtureReason,
    inputDigest: digest.optional(),
    buildDigest: digest.optional(),
    observedBuildDigest: digest.optional(),
    previousBuildDigest: digest.optional(),
    revision: z.enum(['previous', 'current']).optional(),
    observedRevision: z.string().max(32).optional(),
    viteVersion: identifier.optional(),
    folderInstanceId: digest.optional(),
    target: z
      .strictObject({
        instanceId: identifier,
        port: z.number().int().min(1).max(65535),
        origin: z.string().max(64)
      })
      .optional(),
    profileId: digest.optional(),
    browser: z
      .strictObject({ instanceId: identifier, pageId: identifier, version: identifier })
      .optional(),
    viewport: z
      .strictObject({ width: z.number().int().min(1), height: z.number().int().min(1) })
      .optional(),
    assertion: z
      .strictObject({ expected: z.string().max(128), actual: z.string().max(128) })
      .optional(),
    cleanup: z.strictObject({
      endpointClosed: z.boolean(),
      browserStopped: z.boolean(),
      folderRemoved: z.boolean()
    })
  })
)
export const PipelineWebFixtureResult = lazyZodSchema(() =>
  z.strictObject({
    input: PipelineWebFixtureInput,
    report: PipelineWebFixtureObservations
  })
)
export type PipelineWebFixtureResult = z.infer<typeof PipelineWebFixtureResult>

export const PipelineWebFixtureCapability = lazyZodSchema(() =>
  z.strictObject({
    adapter: z.enum(['web-app', 'browser-extension', 'native-mobile', 'desktop']),
    support: z.enum(['supported', 'partial', 'unavailable', 'unknown'])
  })
)
export const PipelineWebFixtureOutcome = lazyZodSchema(() =>
  z.strictObject({
    outcome: z.enum(['pass', 'fail', 'skipped', 'untested']),
    status: z.enum(['passed', 'failed', 'blocked', 'unsupported', 'untested', 'cancelled']),
    reason: z.string()
  })
)

export const PipelineWebFixtureReport = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(PIPELINE_WEB_FIXTURE_VERSION),
    runId: identifier,
    operation: OperationPin,
    outcome: PipelineWebFixtureOutcome,
    executionReceiptId: z.string().optional(),
    effectReceiptId: z.string(),
    acceptanceReceiptId: z.string().optional(),
    evidence: PipelineWebFixtureResult.optional(),
    reportTarget: TargetIdentity.optional(),
    reportCleanup: z
      .strictObject({
        receiptId: PipelineResourceId,
        state: z.enum([
          'removed',
          'not_owned',
          'target_changed',
          'resource_conflict',
          'resource_claim_stale',
          'unknown'
        ])
      })
      .optional()
  })
)
export type PipelineWebFixtureReport = z.infer<typeof PipelineWebFixtureReport>
