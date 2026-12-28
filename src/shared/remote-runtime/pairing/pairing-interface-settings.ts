/** A discovered network adapter picked by the user, followed by name if its address changes. */
export type PairingInterfaceChoice = { name: string; address: string }

export type PairingInterfaceSettings = {
  /** Mobile pairing: adapter picked in the address picker, restored once discovery lists it again (by name after a renumber). */
  mobilePairingInterface?: PairingInterfaceChoice | null
  /** Share this computer: interface picked for "Another device", kept while it is briefly disconnected. */
  runtimePairingInterface?: PairingInterfaceChoice | null
  /** Port the desktop app listens on for paired devices, read at launch; null tries the default and its fallbacks. */
  listenPort?: number | null
  /** Set by "Don't ask again" when removing a phone; one signed in to Orca is asked about all the same. */
  skipRemovePhoneConfirm?: boolean
}
