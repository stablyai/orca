import type {
  PairedDesktopListMobileResult,
  PairedDesktopMobileOfferResult,
  PairedDesktopRevokeMobileResult
} from '../../remote-runtime/pairing/paired-desktop-mobile-offer-contract'

export type PairingRpcResults = {
  'pairing.pairedDesktop.createMobileOffer': PairedDesktopMobileOfferResult
  'pairing.pairedDesktop.listMobile': PairedDesktopListMobileResult
  'pairing.pairedDesktop.revokeMobile': PairedDesktopRevokeMobileResult
}
