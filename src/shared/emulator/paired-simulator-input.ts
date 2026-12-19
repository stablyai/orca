import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  encodeServeSimKeyboardFrame,
  SERVE_SIM_KEYBOARD_MESSAGE_TAG
} from './emulator-keyboard-frame'
import { encodeServeSimTouchFrame, SERVE_SIM_TOUCH_MESSAGE_TAG } from './emulator-touch-frame'

export const pairedSimulatorText = lazyZodSchema(() =>
  z.object({ simulatorText: z.string().min(1).max(1024) })
)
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
export function pairedSimulatorInput(bytes: Uint8Array, held?: Map<number, Uint8Array>) {
  if (bytes.length > 1024) {
    throw new Error('Simulator input is too large.')
  }
  const payload: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(1)))
  if (bytes[0] === SERVE_SIM_TOUCH_MESSAGE_TAG) {
    const point = touch.parse(payload)
    if (point.type === 'end') {
      held?.delete(-1)
    } else {
      held?.set(-1, encodeServeSimTouchFrame({ ...point, type: 'end' }))
    }
    return encodeServeSimTouchFrame(point)
  }
  if (bytes[0] === SERVE_SIM_KEYBOARD_MESSAGE_TAG) {
    const key = keyboard.parse(payload)
    if (key.type === 'up') {
      held?.delete(key.usage)
    } else {
      held?.set(key.usage, encodeServeSimKeyboardFrame({ ...key, type: 'up' }))
    }
    return encodeServeSimKeyboardFrame(key)
  }
  throw new Error('Unsupported simulator input.')
}
