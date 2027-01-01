/** `press` is a momentary down and up; serve-sim spaces them so the guest sees both. */
export type HardwareButtonPhase = 'down' | 'up' | 'press'

export type ServeSimHardwareButtonFrame = {
  /** serve-sim only logs the name; page and usage pick the button. */
  button: string
  page: number
  usage: number
  phase: HardwareButtonPhase
}

const SERVE_SIM_BUTTON_MESSAGE_TAG = 0x04
const SERVE_SIM_DIGITAL_CROWN_MESSAGE_TAG = 0x0a
const MAX_DIGITAL_CROWN_DELTA = 200
const WHEEL_LINE_HEIGHT_PX = 16

function encodeJsonFrame(tag: number, payload: object): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(payload))
  const frame = new Uint8Array(1 + json.length)
  frame[0] = tag
  frame.set(json, 1)
  return frame
}

export function encodeServeSimHardwareButtonFrame(
  button: ServeSimHardwareButtonFrame
): Uint8Array<ArrayBuffer> {
  return encodeJsonFrame(SERVE_SIM_BUTTON_MESSAGE_TAG, button)
}

export function encodeServeSimDigitalCrownFrame(delta: number): Uint8Array<ArrayBuffer> {
  return encodeJsonFrame(SERVE_SIM_DIGITAL_CROWN_MESSAGE_TAG, { delta })
}

/** Simulator.app turns the crown by the wheel's pixel delta, in the host's scroll direction. */
export function digitalCrownDeltaFromWheel(
  deltaY: number,
  deltaMode: number,
  pageHeight: number
): number | null {
  if (!Number.isFinite(deltaY)) {
    return null
  }
  const pixels =
    deltaMode === 1
      ? deltaY * WHEEL_LINE_HEIGHT_PX
      : deltaMode === 2
        ? deltaY * (pageHeight > 0 ? pageHeight : 1)
        : deltaY
  const delta = Math.max(-MAX_DIGITAL_CROWN_DELTA, Math.min(MAX_DIGITAL_CROWN_DELTA, pixels))
  return Math.abs(delta) < 0.01 ? null : delta
}
