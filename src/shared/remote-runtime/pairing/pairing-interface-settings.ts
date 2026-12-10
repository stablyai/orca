/** A discovered network adapter picked by the user, followed by name if its address changes. */
export type PairingInterfaceChoice = { name: string; address: string }

export type PairingInterfaceSettings = {
  /** Mobile pairing: adapter picked in the address picker, restored while it is still listed. */
  mobilePairingInterface?: PairingInterfaceChoice | null
  /** Share this computer: interface picked for "Another device", kept while it is briefly disconnected. */
  runtimePairingInterface?: PairingInterfaceChoice | null
}
