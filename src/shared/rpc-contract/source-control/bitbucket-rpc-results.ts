import type {
  BitbucketConnectResult,
  BitbucketConnectionStatus
} from '../../bitbucket/bitbucket-credentials'

export type BitbucketRpcResults = {
  'bitbucket.connect': BitbucketConnectResult
  'bitbucket.disconnect': { ok: true }
  'bitbucket.status': BitbucketConnectionStatus
}
