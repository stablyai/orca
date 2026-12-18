import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  encodeServeSimKeyboardFrame,
  SERVE_SIM_KEYBOARD_MESSAGE_TAG
} from './emulator-keyboard-frame'
import { encodeServeSimTouchFrame, SERVE_SIM_TOUCH_MESSAGE_TAG } from './emulator-touch-frame'

const touch = lazyZodSchema(() =>
  z.object({
    type: z.enum(['begin', 'move', 'end']),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    edge: z.number().int().min(0).max(255).optional()
  })
)
const keyboard = lazyZodSchema(() =>
  z.object({ type: z.enum(['down', 'up']), usage: z.number().int().min(0).max(255) })
)
export function pairedSimulatorInput(bytes: Uint8Array) {
  if (bytes.length > 1024) {
    throw new Error('Simulator input is too large.')
  }
  const payload: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(1)))
  if (bytes[0] === SERVE_SIM_TOUCH_MESSAGE_TAG) {
    return encodeServeSimTouchFrame(touch.parse(payload))
  }
  if (bytes[0] === SERVE_SIM_KEYBOARD_MESSAGE_TAG) {
    return encodeServeSimKeyboardFrame(keyboard.parse(payload))
  }
  throw new Error('Unsupported simulator input.')
}
