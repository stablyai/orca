import {
  ORCA_CLOUD_OIDC_AUDIENCE,
  ORCA_CLOUD_OIDC_ISSUER,
  buildAwsOidcTrustPolicyJson
} from './project-cloud-oidc-contract'

const AWS_ROLE_ARN_RE = /^arn:aws(?:-[a-z]+)?:iam::(\d{12}):role\/(.+)$/

export function extractAwsAccountIdFromRoleArn(roleArn: string | undefined): string | undefined {
  if (!roleArn) {
    return undefined
  }
  const match = AWS_ROLE_ARN_RE.exec(roleArn.trim())
  return match?.[1]
}

export function extractAwsRoleName(roleArn: string | undefined): string | undefined {
  if (!roleArn) {
    return undefined
  }
  const match = AWS_ROLE_ARN_RE.exec(roleArn.trim())
  if (!match?.[2]) {
    return undefined
  }
  const segments = match[2].split('/').filter(Boolean)
  return segments.at(-1)
}

export function isValidAwsAccountId(value: string): boolean {
  return /^\d{12}$/.test(value.trim())
}

/** Generates a least-privilege AWS IAM permissions policy for reading secrets in Secrets Manager. */
export function buildAwsSecretsPermissionsPolicyJson(args: {
  region?: string
  awsAccountId?: string
  includeKmsDecrypt?: boolean
}): string {
  const region = args.region?.trim() || '<YOUR_AWS_REGION>'
  const accountId = args.awsAccountId?.trim() || '<YOUR_AWS_ACCOUNT_ID>'
  const statements: Record<string, unknown>[] = [
    {
      Sid: 'ReadProjectSecrets',
      Effect: 'Allow',
      Action: ['secretsmanager:GetSecretValue'],
      Resource: `arn:aws:secretsmanager:${region}:${accountId}:secret:*`
    }
  ]
  if (args.includeKmsDecrypt) {
    statements.push({
      Sid: 'DecryptCustomerManagedSecrets',
      Effect: 'Allow',
      Action: ['kms:Decrypt'],
      Resource: `arn:aws:kms:${region}:${accountId}:key/*`,
      Condition: {
        StringEquals: {
          'kms:ViaService': `secretsmanager.${region}.amazonaws.com`
        }
      }
    })
  }
  return JSON.stringify({ Version: '2012-10-17', Statement: statements }, null, 2)
}

/** Generates an idempotent aws CLI script that creates the OIDC provider, IAM role, and permissions policy. */
export function buildAwsOidcCliSetupScript(args: {
  projectId: string
  region?: string
  awsAccountId?: string
  orgId?: string
  roleName?: string
  includeKmsDecrypt?: boolean
}): string {
  const roleName = args.roleName?.trim() || 'orca-secrets-reader'
  const trustPolicy = buildAwsOidcTrustPolicyJson({
    projectId: args.projectId,
    awsAccountId: args.awsAccountId,
    orgId: args.orgId
  })
  const permissionsPolicy = buildAwsSecretsPermissionsPolicyJson({
    region: args.region,
    awsAccountId: args.awsAccountId,
    includeKmsDecrypt: args.includeKmsDecrypt
  })

  return [
    `# 1. Ensure Quibo OIDC identity provider exists (safe to re-run)`,
    `aws iam create-open-id-connect-provider \\`,
    `  --url "${ORCA_CLOUD_OIDC_ISSUER}" \\`,
    `  --client-id-list "${ORCA_CLOUD_OIDC_AUDIENCE}" 2>/dev/null || true`,
    ``,
    `# 2. Create least-privilege IAM role scoped to this Quibo project`,
    `aws iam create-role \\`,
    `  --role-name "${roleName}" \\`,
    `  --assume-role-policy-document '${trustPolicy.replace(/\n\s*/g, ' ')}' \\`,
    `  --query 'Role.Arn' --output text`,
    ``,
    `# 3. Attach Secrets Manager read permission`,
    `aws iam put-role-policy \\`,
    `  --role-name "${roleName}" \\`,
    `  --policy-name "OrcaReadProjectSecrets" \\`,
    `  --policy-document '${permissionsPolicy.replace(/\n\s*/g, ' ')}'`
  ].join('\n')
}
