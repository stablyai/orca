export type PairedE2EEAuthReply =
  | { kind: 'authenticated'; mobileHostProof?: string }
  // errorDeviceId: the device a sealed verdict names (device_revoked); a client acts only on its own.
  | { kind: 'rejected'; type: string | null; errorCode: string | null; errorDeviceId?: string }
  | { kind: 'invalid' }

export type MobileAccessVerifier = {
  requiresProof: () => boolean
  issueProof: (transcript: string) => Promise<string | null>
  verifyHostProof: (transcript: string, proof: string) => Promise<boolean>
  requestSignIn: () => void
}

export class PairedE2EEAuthenticationError extends Error {
  constructor(
    readonly code?: string,
    readonly deviceId?: string
  ) {
    super(
      code ? `E2EE device authentication rejected (${code})` : 'E2EE device authentication rejected'
    )
  }
}

export function classifyPairedE2EEV2AuthReply(
  reply: unknown,
  transcriptHashB64: string,
  requireMobileHostProof = false
): PairedE2EEAuthReply {
  if (
    !isRecord(reply) ||
    reply.type !== 'e2ee_authenticated' ||
    reply.v !== 2 ||
    reply.transcriptHashB64 !== transcriptHashB64
  ) {
    return rejectedReply(reply)
  }
  const keys = Object.keys(reply).sort().join(',')
  if (requireMobileHostProof) {
    return keys === 'mobileAccessVerified,mobileHostProof,transcriptHashB64,type,v' &&
      reply.mobileAccessVerified === true &&
      typeof reply.mobileHostProof === 'string' &&
      reply.mobileHostProof.length > 0
      ? { kind: 'authenticated', mobileHostProof: reply.mobileHostProof }
      : { kind: 'invalid' }
  }
  return keys === 'transcriptHashB64,type,v' ? { kind: 'authenticated' } : rejectedReply(reply)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function readStringField(value: unknown, field: string): string | null {
  return isRecord(value) && typeof value[field] === 'string' ? value[field] : null
}

export function rejectedReply(reply: unknown): PairedE2EEAuthReply {
  const error = isRecord(reply) ? reply.error : undefined
  const errorDeviceId = readStringField(error, 'deviceId')
  return {
    kind: 'rejected',
    type: readStringField(reply, 'type'),
    errorCode: readStringField(error, 'code'),
    ...(errorDeviceId ? { errorDeviceId } : {})
  }
}

export function authRejectionError(
  reply: Extract<PairedE2EEAuthReply, { kind: 'rejected' }>,
  mobileAccess: MobileAccessVerifier | undefined,
  sentProof: boolean
): Error {
  if (
    mobileAccess &&
    reply.type === 'e2ee_error' &&
    (reply.errorCode === 'mobile_access_required' || reply.errorCode === 'mobile_access_disabled')
  ) {
    if (reply.errorCode === 'mobile_access_required' && !sentProof) {
      mobileAccess.requestSignIn()
    }
    // Policy denials must never revoke a device key or downgrade to a bearer token.
    return new Error(reply.errorCode)
  }
  return new PairedE2EEAuthenticationError(
    reply.errorCode ?? undefined,
    reply.errorDeviceId ?? undefined
  )
}
