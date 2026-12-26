import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { linuxPackageTypeSchema } from './telemetry-app-event-schemas'

const OUTCOMES = [
  'install_started',
  'manual_handoff',
  'check_failed',
  'download_failed',
  'install_failed',
  'recovery_unavailable'
] as const
// Closed per-cause reason enum — never 'other', zero free text, paths, or PII.
const REASONS = [
  'network_unreachable',
  'release_not_ready',
  'release_unavailable',
  'rate_limited',
  'timeout',
  'manifest_invalid',
  'proxy_auth',
  'http_status',
  'team_policy',
  'unclassified_check_error',
  'network_interrupted',
  'checksum_mismatch',
  'disk_space',
  'externally_managed',
  'marker_unusable',
  'metadata_unusable',
  'unclassified_download_error',
  'running_instances',
  'busy',
  'unresponsive',
  'signature_check_blocked',
  'signature_mismatch',
  'checkpoint_failed',
  'staging_timeout',
  'serve_not_supervised',
  'serve_handoff_failed',
  'noexec_or_permission',
  'unclassified_install_error',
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
const TRIGGERS = ['manual', 'automatic', 'team_policy', 'remote'] as const

export type AppUpdateOutcome = (typeof OUTCOMES)[number]
export type AppUpdateOutcomeReason = (typeof REASONS)[number]
export type AppUpdateTrigger = (typeof TRIGGERS)[number]

export const appUpdateOutcomeSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(OUTCOMES),
      reason: z.enum(REASONS).optional(),
      package_type: linuxPackageTypeSchema.optional(),
      repo_configured: z.boolean().optional(),
      user_initiated: z.boolean().optional(),
      trigger: z.enum(TRIGGERS).optional()
    })
    .strict()
)
