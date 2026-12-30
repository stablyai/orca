import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  BROWSER_VIEWPORT_MAX_DIMENSION,
  BROWSER_VIEWPORT_MAX_SCALE,
  BROWSER_VIEWPORT_MIN_SCALE,
  isBrowserViewportDimension,
  isBrowserViewportScale
} from '../../browser/guest-lifecycle/browser-viewport-limits'
import {
  parseBrowserSetMediaInput,
  parseBrowserSetTimezoneInput
} from '../../browser/automation/browser-page-emulation'
import {
  BrowserTarget,
  ExpectUrlBrowserTarget,
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalPlainString,
  requiredString
} from '../rpc-param-primitives'

export * from './browser-interaction-params'

export const CookieGet = lazyZodSchema(() =>
  BrowserTarget.extend({
    url: OptionalPlainString
  })
)

export const CookieSet = lazyZodSchema(() =>
  BrowserTarget.extend({
    name: z.custom<string>((v) => typeof v === 'string' && v.length > 0, {
      message: 'Missing name or value'
    }),
    value: z.custom<string>((v) => typeof v === 'string', {
      message: 'Missing name or value'
    }),
    domain: OptionalPlainString,
    path: OptionalPlainString,
    secure: OptionalBoolean,
    httpOnly: OptionalBoolean,
    sameSite: OptionalPlainString,
    expires: OptionalFiniteNumber
  })
)

export const CookieDelete = lazyZodSchema(() =>
  BrowserTarget.extend({
    name: requiredString('Missing cookie name'),
    domain: OptionalPlainString,
    url: OptionalPlainString
  })
)

export const Viewport = lazyZodSchema(() => {
  const dimension = z
    .custom<number>(isBrowserViewportDimension, {
      message: `Width and height must be whole numbers from 1 to ${BROWSER_VIEWPORT_MAX_DIMENSION}`
    })
    .optional()
  return BrowserTarget.extend({
    width: dimension,
    height: dimension,
    deviceScaleFactor: z
      .custom<number>(isBrowserViewportScale, {
        message: `Scale must be between ${BROWSER_VIEWPORT_MIN_SCALE} and ${BROWSER_VIEWPORT_MAX_SCALE}`
      })
      .nullish()
      .transform((v) => v ?? undefined),
    mobile: OptionalBoolean,
    // Holds the size across loads; older desktop viewers send sizes on every pane resize and must not.
    hold: OptionalBoolean,
    reset: OptionalBoolean
  }).refine((v) => v.reset === true || (v.width !== undefined && v.height !== undefined), {
    message: 'Width and height must be positive numbers'
  })
})

export const Geolocation = lazyZodSchema(() =>
  BrowserTarget.extend({
    latitude: z.custom<number>((v) => typeof v === 'number', {
      message: 'Missing latitude or longitude'
    }),
    longitude: z.custom<number>((v) => typeof v === 'number', {
      message: 'Missing latitude or longitude'
    }),
    accuracy: OptionalFiniteNumber
  })
)

export const InterceptEnable = lazyZodSchema(() =>
  BrowserTarget.extend({
    patterns: z
      .unknown()
      .transform((v) => (Array.isArray(v) ? (v as string[]) : undefined))
      .pipe(z.union([z.array(z.string()), z.undefined()]))
      .optional()
  })
)

export const MouseXY = lazyZodSchema(() =>
  ExpectUrlBrowserTarget.extend({
    skipPointerEffects: z.literal(true).optional(),
    x: z.custom<number>((v) => typeof v === 'number', {
      message: 'Missing required x and y coordinates'
    }),
    y: z.custom<number>((v) => typeof v === 'number', {
      message: 'Missing required x and y coordinates'
    })
  })
)

const BROWSER_MOUSE_MODIFIERS = ['cmd', 'ctrl', 'alt', 'shift'] as const
export type BrowserMouseModifier = (typeof BROWSER_MOUSE_MODIFIERS)[number]

export const MouseModifiers = lazyZodSchema(() =>
  z
    .unknown()
    .transform((v) => (Array.isArray(v) ? v : undefined))
    .pipe(z.union([z.array(z.enum(BROWSER_MOUSE_MODIFIERS)), z.undefined()]))
    .optional()
)

// Older hosts strip `modifiers`, `x`, and `y` from mouseDown/mouseUp; clients check `positioned: true` before skipping mouseMove.
export const MouseButton = lazyZodSchema(() =>
  ExpectUrlBrowserTarget.extend({
    button: OptionalPlainString,
    modifiers: MouseModifiers,
    x: OptionalFiniteNumber,
    y: OptionalFiniteNumber,
    captureClipboard: z.literal(true).optional(),
    clipboardViewerId: z.string().min(1).max(128).optional()
  })
)

export const MouseWheel = lazyZodSchema(() =>
  ExpectUrlBrowserTarget.extend({
    skipPointerEffects: z.literal(true).optional(),
    dy: z.custom<number>((v) => typeof v === 'number', {
      message: 'Missing required --dy'
    }),
    dx: OptionalFiniteNumber,
    // Optional cursor position collapses mobile scroll from mouseMove + mouseWheel (2 RTTs) into 1 RTT.
    x: OptionalFiniteNumber,
    y: OptionalFiniteNumber
  })
)

export const SetDevice = lazyZodSchema(() =>
  BrowserTarget.extend({
    name: requiredString('Missing required --name')
  })
)

export const SetOffline = lazyZodSchema(() =>
  BrowserTarget.extend({
    state: OptionalPlainString
  })
)

export const SetHeaders = lazyZodSchema(() =>
  BrowserTarget.extend({
    headers: requiredString('Missing required --headers (JSON string)')
  })
)

export const SetCredentials = lazyZodSchema(() =>
  BrowserTarget.extend({
    user: z.custom<string>((v) => typeof v === 'string' && v.length > 0, {
      message: 'Missing required --user and --pass'
    }),
    pass: z.custom<string>((v) => typeof v === 'string', {
      message: 'Missing required --user and --pass'
    })
  })
)

export const SetMedia = lazyZodSchema(() =>
  BrowserTarget.extend({
    colorScheme: z.string().optional(),
    reducedMotion: z.string().optional(),
    forcedColors: z.string().optional(),
    reset: OptionalBoolean
  }).superRefine((value, context) => {
    const parsed = parseBrowserSetMediaInput(value)
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message })
    }
  })
)

export const SetTimezone = lazyZodSchema(() =>
  BrowserTarget.extend({
    timezone: z.string().optional(),
    reset: OptionalBoolean
  }).superRefine((value, context) => {
    const parsed = parseBrowserSetTimezoneInput(value)
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message })
    }
  })
)

export const ClipboardWrite = lazyZodSchema(() =>
  BrowserTarget.extend({
    text: requiredString('Missing required --text')
  })
)

export const DialogAccept = lazyZodSchema(() =>
  ExpectUrlBrowserTarget.extend({
    text: OptionalPlainString
  })
)

export const StorageKey = lazyZodSchema(() =>
  BrowserTarget.extend({
    key: requiredString('Missing required --key')
  })
)

export const StorageKeyValue = lazyZodSchema(() =>
  ExpectUrlBrowserTarget.extend({
    key: z.custom<string>((v) => typeof v === 'string' && v.length > 0, {
      message: 'Missing required --key and --value'
    }),
    value: z.custom<string>((v) => typeof v === 'string', {
      message: 'Missing required --key and --value'
    })
  })
)
