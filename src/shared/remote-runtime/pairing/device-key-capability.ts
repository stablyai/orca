// Keep crypto out: protocol-version reaches the relocated Windows daemon bundle, which cannot resolve crypto packages. Proofs live in device-key-proof.ts.

// Older hosts reject key-auth as bad_auth and lack registerDeviceKey; migrate/present keys only after capability negotiation.
export const DEVICE_KEY_RUNTIME_CAPABILITY = 'pairing.device-key.v1' as const

// Why: registerDeviceKey's params are strict on older hosts, so `ephemeral` is sent only when advertised.
export const DEVICE_KEY_EPHEMERAL_RUNTIME_CAPABILITY = 'pairing.device-key-ephemeral.v1' as const

// Why: older hosts reject registerDeviceKey on already-keyed sockets with device_already_keyed.
export const DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY = 'pairing.device-label-refresh.v1' as const

export const DEVICE_KEY_RUNTIME_CAPABILITIES = [
  DEVICE_KEY_RUNTIME_CAPABILITY,
  DEVICE_KEY_EPHEMERAL_RUNTIME_CAPABILITY,
  DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY
] as const

// Hosts that take clientCapabilities on direct v2 token auth; older v2 hosts answer that auth with bad_auth.
export const E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY =
  'pairing.e2ee-v2-token-capabilities.v1' as const

// Hosts that accept optional `ciphers` negotiation in E2EE v2 hello and hardware-accelerated AES-256-GCM frames.
export const E2EE_V2_AES256GCM_RUNTIME_CAPABILITY = 'pairing.e2ee-v2-aes256gcm.v1' as const

// Hosts that accept optional `kems` in E2EE v2 hello; older hosts reject unknown hello fields.
export const E2EE_V2_MLKEM768_RUNTIME_CAPABILITY = 'pairing.e2ee-v2-mlkem768.v1' as const

export const REGISTER_DEVICE_KEY_METHOD = 'pairing.registerDeviceKey' as const
