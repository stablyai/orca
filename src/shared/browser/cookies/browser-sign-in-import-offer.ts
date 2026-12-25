/** Offer to import one site's login from another browser on this computer, shown on its sign-in page. */

/** Global settings the sign-in import suggestion owns; absent means on. */
export type BrowserSignInImportGlobalSettings = {
  browserSuggestSignInImport?: boolean
}

export type BrowserSignInImportSource = {
  browserFamily: string
  browserLabel: string
  profileDirectory: string
  profileName: string
}

export type BrowserSignInImportOffer = {
  offerId: string
  /** Registrable domain, e.g. "github.com"; the import covers it and its subdomains. */
  site: string
  source: BrowserSignInImportSource
}

export type BrowserSignInImportOfferChangedEvent = {
  browserPageId: string
  offer: BrowserSignInImportOffer | null
}

/** `imported` tells main the suggestion did its job, so the site isn't offered again this session. */
export type BrowserSignInImportOfferAction = 'not-now' | 'never' | 'imported'

export const BROWSER_SIGN_IN_IMPORT_OFFER_CHANGED_CHANNEL = 'browser:signInImportOfferChanged'
export const BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL = 'browser:listSignInImportOffers'
export const BROWSER_SIGN_IN_IMPORT_OFFER_RESPOND_CHANNEL = 'browser:respondSignInImportOffer'
