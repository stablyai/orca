export const ORCA_CLOUD_OIDC_ISSUER = 'https://oidc.orca.dev'
export const ORCA_CLOUD_OIDC_AUDIENCE = 'sts.amazonaws.com'
export const ORCA_CLOUD_OIDC_TTL_SECONDS = 300

export type ProjectOidcPrincipalKind = 'user-workspace' | 'bot' | 'snapshot-build'

export type ProjectOidcClaims = {
  iss: string
  aud: string
  sub: string
  org_id: string
  project_id: string
  principal_kind: ProjectOidcPrincipalKind
  principal_id: string
  iat: number
  exp: number
}

export function buildProjectOidcSubject(args: {
  orgId: string
  projectId: string
  principalKind: ProjectOidcPrincipalKind
  principalId: string
}): string {
  return `org:${args.orgId}:project:${args.projectId}:principal:${args.principalKind}:${args.principalId}`
}

export function buildProjectOidcClaims(args: {
  orgId: string
  projectId: string
  principalKind: ProjectOidcPrincipalKind
  principalId: string
  nowSeconds?: number
  ttlSeconds?: number
  issuer?: string
  audience?: string
}): ProjectOidcClaims {
  const iat = Math.floor(args.nowSeconds ?? Date.now() / 1000)
  const ttl = Math.max(60, Math.min(900, args.ttlSeconds ?? ORCA_CLOUD_OIDC_TTL_SECONDS))
  return {
    iss: args.issuer ?? ORCA_CLOUD_OIDC_ISSUER,
    aud: args.audience ?? ORCA_CLOUD_OIDC_AUDIENCE,
    sub: buildProjectOidcSubject(args),
    org_id: args.orgId,
    project_id: args.projectId,
    principal_kind: args.principalKind,
    principal_id: args.principalId,
    iat,
    exp: iat + ttl
  }
}

/** Generates a least-privilege AWS IAM OIDC trust policy scoped to a single Orca Project. */
export function buildAwsOidcTrustPolicyJson(args: {
  projectId: string
  orgId?: string
  awsAccountId?: string
  issuer?: string
  audience?: string
}): string {
  const issuer = args.issuer ?? ORCA_CLOUD_OIDC_ISSUER
  const issuerHost = issuer.replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const audience = args.audience ?? ORCA_CLOUD_OIDC_AUDIENCE
  const accountId = args.awsAccountId?.trim() || '<YOUR_AWS_ACCOUNT_ID>'
  const rawOrg = args.orgId?.trim()
  if (rawOrg === '*') {
    throw new Error('Wildcard orgId is not permitted in an AWS OIDC trust policy')
  }
  const orgSegment = rawOrg || '<YOUR_ORCA_ORG_ID>'
  const policy = {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Principal: {
          Federated: `arn:aws:iam::${accountId}:oidc-provider/${issuerHost}`
        },
        Action: 'sts:AssumeRoleWithWebIdentity',
        Condition: {
          StringEquals: {
            [`${issuerHost}:aud`]: audience
          },
          StringLike: {
            [`${issuerHost}:sub`]: `org:${orgSegment}:project:${args.projectId}:principal:*`
          }
        }
      }
    ]
  }
  return JSON.stringify(policy, null, 2)
}
