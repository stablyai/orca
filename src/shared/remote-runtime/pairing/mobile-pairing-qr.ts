const QUIET_ZONE_MODULES = 4
const MODULE_PITCH_PX = 2

/** White the bitmap carries on each side of the code. */
export const PAIRING_QR_QUIET_ZONE_PX = QUIET_ZONE_MODULES * MODULE_PITCH_PX

/** Renders a pairing URL at whole pixels per module; nulls when it will not fit. */
export async function encodeMobilePairingQr(
  pairingUrl: string
): Promise<{ qrDataUrl: string | null; qrSize: number | null }> {
  try {
    const { default: QRCode } = await import('qrcode')
    const qrCode = QRCode.create(pairingUrl, { errorCorrectionLevel: 'M' })
    const qrDataUrl = await QRCode.toDataURL(pairingUrl, {
      errorCorrectionLevel: 'M',
      margin: QUIET_ZONE_MODULES,
      scale: MODULE_PITCH_PX
    })
    return {
      qrDataUrl,
      qrSize: qrCode.modules.size * MODULE_PITCH_PX + 2 * PAIRING_QR_QUIET_ZONE_PX
    }
  } catch {
    return { qrDataUrl: null, qrSize: null }
  }
}
