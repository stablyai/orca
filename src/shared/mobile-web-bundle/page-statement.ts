import type { MobileWebBundleManifest, MobileWebBundleRoute } from './manifest-contract'
import { computeMobileWebBundleId } from './manifest-contract'

/** Bump when the statement says something new, and sign both versions until no phone reads only the old one. */
export const MOBILE_WEB_PAGE_STATEMENT_VERSION = 1

type Route = Omit<MobileWebBundleRoute, 'canOwnHostArea' | 'canOwnHostAreaAcrossLayouts'> & {
  readonly canOwnHostArea?: boolean
  readonly canOwnHostAreaAcrossLayouts?: boolean
}
type HashedAsset = Parameters<typeof computeMobileWebBundleId>[0][number]

export type MobileWebPageStatementSource = Pick<
  MobileWebBundleManifest,
  | 'desktopVersion'
  | 'minCompatibleRuntimeProtocolVersion'
  | 'runtimeProtocolVersion'
  | 'pageVersion'
> & {
  readonly schemaVersion: number
  readonly entrypoint: string
  readonly assets: readonly HashedAsset[]
  readonly routes: readonly Route[]
  readonly app: { readonly assets: readonly HashedAsset[]; readonly routes: readonly Route[] }
}

const statedRoute = (route: Route): unknown[] => [
  route.pathname,
  route.grants,
  route.optionalGrants ?? [],
  route.canOwnHostArea === true,
  route.canOwnHostAreaAcrossLayouts === true
]

/** What a page's signature vouches for: every file by its hash, what each screen may ask of the phone, and which computers it can drive. */
export function mobileWebPageStatement(manifest: MobileWebPageStatementSource): string {
  return JSON.stringify([
    'orca-mobile-page',
    MOBILE_WEB_PAGE_STATEMENT_VERSION,
    manifest.schemaVersion,
    manifest.desktopVersion,
    manifest.pageVersion ?? 0,
    manifest.minCompatibleRuntimeProtocolVersion,
    manifest.runtimeProtocolVersion,
    manifest.entrypoint,
    computeMobileWebBundleId(manifest.assets),
    computeMobileWebBundleId(manifest.app.assets),
    manifest.routes.map(statedRoute),
    manifest.app.routes.map(statedRoute)
  ])
}
