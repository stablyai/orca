import type {
  PairedDesktopListMobileResult,
  PairedDesktopMobileOfferResult,
  PairedDesktopRevokeMobileResult
} from '../../remote-runtime/pairing/paired-desktop-mobile-offer-contract'

import type { PairingCreateOfferResult } from '../../remote-runtime/pairing/pairing-create-offer-contract'
import type {
  PairingListDevicesResult,
  PairingRevokeDeviceResult
} from '../../remote-runtime/pairing/pairing-device-admin-contract'

export type PairingRpcResults = {
  'pairing.createOffer': PairingCreateOfferResult
  'pairing.listDevices': PairingListDevicesResult
  'pairing.pairedDesktop.createMobileOffer': PairedDesktopMobileOfferResult
  'pairing.pairedDesktop.listMobile': PairedDesktopListMobileResult
  'pairing.pairedDesktop.revokeMobile': PairedDesktopRevokeMobileResult
  'pairing.revokeDevice': PairingRevokeDeviceResult
}
