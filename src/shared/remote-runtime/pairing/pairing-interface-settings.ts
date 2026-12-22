/** A discovered network adapter picked by the user, followed by name if its address changes. */
export type PairingInterfaceChoice = { name: string; address: string }

export type PairingInterfaceSettings = {
  /** Mobile pairing: adapter picked in the address picker, restored once discovery lists it again (by name after a renumber). */
  mobilePairingInterface?: PairingInterfaceChoice | null
  /** Share this computer: interface picked for "Another device", kept while it is briefly disconnected. */
  runtimePairingInterface?: PairingInterfaceChoice | null
  /** Share this computer: offer browser links only for HTTPS endpoints or loopback; native client pairing unaffected. */
  runtimePairingHttpsOnly?: boolean
  /** Set by "Don't ask again" when removing a phone; one signed in to Orca is asked about all the same. */
  skipRemovePhoneConfirm?: boolean
}
