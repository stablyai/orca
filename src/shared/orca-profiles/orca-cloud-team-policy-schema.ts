import { z } from 'zod'
import { validRange } from 'semver'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { pluginMarketplaceGitSourceSchema } from '../plugins/catalog/plugin-marketplace'
import { isQualifiedPluginKey } from '../plugins/manifest/plugin-manifest'
import { isValidAppVersion } from '../app-lifecycle/identity/app-version'

const requiredPluginRuleSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().refine(isQualifiedPluginKey),
    catalog: z.union([z.enum(['official', 'community']), pluginMarketplaceGitSourceSchema]),
    version: z
      .string()
      .max(128)
      .refine((range) => range.trim().length > 0 && validRange(range) !== null)
  })
)

export const agentCliPolicyModeSchema = lazyZodSchema(() =>
  z.enum(['member', 'off', 'remind', 'auto', 'unknown']).catch('unknown')
)

export const orcaCloudTeamPolicySchema = lazyZodSchema(() =>
  z.object({
    orgIds: z.array(z.string().min(1)).min(1),
    mobileAccess: z.enum(['unrestricted', 'requireSignIn', 'disabled']).optional(),
    mobileAccessOrgIds: z.array(z.string().min(1)).optional(),
    reportingOrgIds: z.array(z.string().min(1)).optional(),
    internalCatalogs: z.array(pluginMarketplaceGitSourceSchema).optional(),
    internalCatalogAttribution: z
      .array(
        z.object({ catalog: pluginMarketplaceGitSourceSchema, teamNames: z.array(z.string()) })
      )
      .optional(),
    requiredPlugins: z.array(z.string().refine(isQualifiedPluginKey)).optional(),
    requiredPluginRules: z.array(requiredPluginRuleSchema).optional(),
    blockedPlugins: z.array(z.string().refine(isQualifiedPluginKey)).optional(),
    agentCliUpdateMode: agentCliPolicyModeSchema.optional(),
    updateChannel: z.enum(['stable', 'rc']).optional(),
    updateDelayDays: z.number().int().min(0).max(90).optional(),
    minimumVersion: z.string().max(64).refine(isValidAppVersion).optional(),
    disableUpdates: z.boolean().optional(),
    forceUpdates: z.boolean().optional(),
    forceUpdateDelayDays: z.number().int().min(0).max(30).optional(),
    forceUsesMemberDelay: z.boolean().optional(),
    restartDeadlineHours: z.number().int().min(1).max(168).optional(),
    disableTelemetry: z.boolean().optional()
  })
)

export type RequiredPluginRule = z.infer<typeof requiredPluginRuleSchema>
export type OrcaCloudTeamPolicy = z.infer<typeof orcaCloudTeamPolicySchema>
