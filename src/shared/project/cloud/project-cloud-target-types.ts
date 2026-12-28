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
  machineSize: ProjectCloudMachineSize
  region?: string
  activeBuildId?: string
  githubInstallationId?: string
  secretProviderMode: ProjectCloudSecretProviderMode
  externalVault?: ProjectCloudExternalVaultConfig
  /** Optional cloud-specific build script override when not authored in orca.yaml `scripts.initialize`. */
  installScriptOverride?: string
}
