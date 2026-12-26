import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { linuxPackageTypeSchema } from './telemetry-app-event-schemas'

export const APP_UPDATE_OUTCOMES = [
  'install_started',
  'manual_handoff',
  'check_failed',
  'download_failed',
  'install_failed',
  'recovery_unavailable'
] as const

export type AppUpdateOutcome = (typeof APP_UPDATE_OUTCOMES)[number]

// Closed per-cause reason enum — never 'other', zero free text, paths, or PII.
export const APP_UPDATE_OUTCOME_REASONS = [
  // Check failures
  'network_unreachable',
  'release_not_ready',
  'rate_limited',
  'timeout',
  'manifest_invalid',
  'proxy_auth',
  'http_status',
  'team_policy',
  'unclassified_check_error',
  // Download failures
  'network_interrupted',
  'checksum_mismatch',
  'disk_space',
  'externally_managed',
  'marker_unusable',
  'metadata_unusable',
  'unclassified_download_error',
  // Install failures
  'running_instances',
  'busy',
  'unresponsive',
  'signature_check_blocked',
  'checkpoint_failed',
  'staging_timeout',
  'serve_not_supervised',
  'serve_handoff_failed',
  'noexec_or_permission',
  'unclassified_install_error',
  // Manual handoff and Linux package recovery
  'downloaded_manual_card',
  'copy_command',
  'show_package',
  'missing',
  'not_regular',
  'hash_mismatch',
  'read_failed',
  'no_sudo',
  'no_package_manager',
  'invalid_package_path'
] as const

export type AppUpdateOutcomeReason = (typeof APP_UPDATE_OUTCOME_REASONS)[number]

export const APP_UPDATE_TRIGGERS = ['manual', 'automatic', 'team_policy', 'remote', 'quit'] as const

export type AppUpdateTrigger = (typeof APP_UPDATE_TRIGGERS)[number]

export const appUpdateOutcomeSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(APP_UPDATE_OUTCOMES),
      reason: z.enum(APP_UPDATE_OUTCOME_REASONS).optional(),
      package_type: linuxPackageTypeSchema.optional(),
      repo_configured: z.boolean().optional(),
      user_initiated: z.boolean().optional(),
      trigger: z.enum(APP_UPDATE_TRIGGERS).optional()
    })
    .strict()
)
