import { describe, expect, it } from 'vitest'
import { extractAwsRoleName } from './aws-secrets-permissions-policy'

describe('extractAwsRoleName', () => {
  it.each([
    'arn:aws:iam::123456789012:role/path/MyRole',
    'arn:aws-cn:iam::123456789012:role/path/MyRole',
    'arn:aws-us-gov:iam::123456789012:role/path/MyRole',
    'arn:aws-iso-b:iam::123456789012:role/path/MyRole'
  ])('returns the role name for %s', (arn) => {
    expect(extractAwsRoleName(arn)).toBe('MyRole')
  })

  it('returns undefined for non-role ARNs', () => {
    expect(extractAwsRoleName('arn:aws-us-gov:iam::123456789012:user/MyUser')).toBeUndefined()
  })
})
