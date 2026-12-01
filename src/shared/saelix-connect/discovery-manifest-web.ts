import { addFailure, type DiscoveryValidationContext } from './discovery-manifest-failures'
import { readObject, readString, rejectUnknownMembers } from './discovery-manifest-readers'
import type { SaelixConnectWeb } from './discovery-manifest-types'
import { parseDiscoveryUrl } from './discovery-url'
import type { JsonObject } from './discovery-json-value'

const WEB_MEMBERS = ['baseUrl'] as const

export function readWeb(
  root: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectWeb | undefined {
  const web = readObject(
    root,
    'web',
    '',
    { missing: 'manifest_missing_member', invalid: 'manifest_member_invalid' },
    context
  )
  if (web === undefined) {
    return undefined
  }
  rejectUnknownMembers(web, WEB_MEMBERS, '/web', context)
  const baseUrl = readString(web, 'baseUrl', '/web', { invalid: 'web_base_url_invalid' }, context)
  if (baseUrl === undefined) {
    return undefined
  }
  const parsed = parseDiscoveryUrl(baseUrl, {
    allowLoopbackHttp: context.allowLoopbackHttp
  })
  if (!parsed.ok) {
    addFailure(context, 'web_base_url_invalid', '/web/baseUrl', parsed.reason)
    return undefined
  }
  if (parsed.url.origin !== context.manifestOrigin) {
    addFailure(
      context,
      'web_origin_mismatch',
      '/web/baseUrl',
      'must have the origin that served the manifest'
    )
    return undefined
  }
  return { baseUrl }
}
