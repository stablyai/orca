import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ProfileCreate = lazyZodSchema(() =>
  z
    .object({
      label: z.string('Missing required --label').trim().min(1, 'Missing required --label'),
      // Reject unknown scopes rather than silently coercing to isolated (#1397).
      scope: z.enum(['isolated', 'imported']),
      userAgentMode: z.unknown().optional()
    })
    .superRefine((value, context) => {
      // Reject the retired field so older clients cannot mistake success for per-profile identity support.
      if (value.userAgentMode !== undefined) {
        context.addIssue({
          code: 'custom',
          message: 'browser_profile_user_agent_mode_is_now_app_wide',
          path: ['userAgentMode']
        })
      }
    })
    .transform(({ label, scope }) => ({ label, scope }))
)

export const ProfileRename = lazyZodSchema(() =>
  z.object({
    profileId: z.string('Missing required --profile').min(1, 'Missing required --profile'),
    label: z.string('Missing required --label').trim().min(1, 'Missing required --label')
  })
)

export const BrowserIdentitySet = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['clean', 'native']),
    // Opt-in overwrite of corrupt or newer-version data; the host backs the old bytes up first.
    reset: z.boolean().optional()
  })
)
