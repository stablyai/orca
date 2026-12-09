export type ProjectCloudMachineSize = 'standard' | 'large'

export type ProjectCloudSecretProviderMode = 'cloud-vault' | 'external-vault' | 'hybrid'

export type ProjectCloudExternalVaultConfig =
  | {
      provider: 'aws-secrets-manager'
      /** IAM role ARN assumed via OIDC in Orca Cloud (no static AWS keys stored). */
      roleArn: string
      region: string
    }
  | {
      provider: 'onepassword'
      /** Optional 1Password Connect server URL; omitted uses a 1Password Service Account. */
      connectHost?: string
    }

/** Cloud execution target metadata attached to a unified Project.
 * Replaces standalone Cloud `environments` and `CloudApiProject` wrappers. */
export type ProjectCloudTarget = {
  /** Set when the project runs on Orca Cloud: `projectId` is its Cloud project (`env_…`). */
  kind?: 'orca-cloud'
  projectId?: string
  /** Names (never values) this desktop last synced there, so a sync removes only names it removed. */
  syncedNames?: { envVars: string[]; secrets: string[] }
  syncedRevision?: number
  machineSize: ProjectCloudMachineSize
  region?: string
  activeBuildId?: string
  githubInstallationId?: string
  secretProviderMode: ProjectCloudSecretProviderMode
  externalVault?: ProjectCloudExternalVaultConfig
  /** Optional cloud-specific build script override when not authored in orca.yaml `scripts.initialize`. */
  installScriptOverride?: string
}
