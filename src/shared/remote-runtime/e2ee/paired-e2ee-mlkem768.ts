import { ml_kem768 } from '@noble/post-quantum/ml-kem'
import type { PairedE2EEPrimitives } from './paired-e2ee-primitives'

// Pure JS for Hermes and insecure-context browsers; keep out of the unbundled CLI graph like the noble key schedule.
export const NOBLE_MLKEM768: NonNullable<PairedE2EEPrimitives['mlKem768']> = {
  keygen: (seed) => ml_kem768.keygen(seed),
  decapsulate: (cipherText, secretKey) => ml_kem768.decapsulate(cipherText, secretKey)
}
