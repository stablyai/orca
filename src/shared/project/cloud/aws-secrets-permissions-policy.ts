const AWS_ROLE_ARN_RE = /^arn:aws(?:-[a-z]+)?:iam::(\d{12}):role\/(.+)$/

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
