import { AndroidApkPart } from '../../emulator/android-apk-transfer'
import { z } from 'zod'
import { ANDROID_GPU_MODES } from '../../emulator/emulator-boot-settings'
import { EMULATOR_CAPTURE_CHUNK_BYTES } from '../../emulator/emulator-capture'
import { EMULATOR_KEY_NAMES, normalizeEmulatorKeyName } from '../../emulator/emulator-key-name'
import { parseEmulatorUrl } from '../../emulator/emulator-url'
import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WorktreeParam = lazyZodSchema(() =>
  z.object({ worktree: z.string().optional() }).partial()
)

export const TapParams = lazyZodSchema(() =>
  z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    /** x and y come from an `emulator.ax` frame of an app drawn this way up; iOS maps them to the device. */
    axOrientation: z.enum(['portrait', 'landscape']).optional(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const GesturePoint = lazyZodSchema(() =>
  z.object({
    edge: z.number().int().min(0).max(4).optional(),
    type: z.enum(['begin', 'move', 'end']),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1)
  })
)

export const GestureParams = lazyZodSchema(() =>
  z.object({
    points: z.array(GesturePoint).min(2).max(64),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const TypeParams = lazyZodSchema(() =>
  z.object({
    text: z.string(),
    // The pane's paste: one pasteboard insert that keeps newlines as text.
    paste: z.boolean().optional(),
    /** Fail instead of letting the text reach a process's arguments or the device's clipboard. */
    sensitive: z.boolean().optional(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const KeyParams = lazyZodSchema(() =>
  z.object({
    key: z.string().refine((value) => normalizeEmulatorKeyName(value) !== null, {
      message: `Unknown emulator key; expected one of: ${EMULATOR_KEY_NAMES.join(', ')}`
    }),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const ButtonParams = lazyZodSchema(() =>
  z.object({
    name: z.string(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const RotateOrientation = lazyZodSchema(() =>
  z.enum(['portrait', 'portrait_upside_down', 'landscape_left', 'landscape_right'])
)

export const RotateParams = lazyZodSchema(() =>
  z.object({
    orientation: RotateOrientation,
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const ExecParams = lazyZodSchema(() =>
  z.object({
    command: z.string(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const LaunchParams = lazyZodSchema(() =>
  z.object({
    package: z.string(),
    activity: z.string().optional(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const PermissionsParams = lazyZodSchema(() =>
  z
    .object({
      op: z.enum(['grant', 'revoke', 'reset']),
      package: z.string().optional(),
      permission: z.string().optional(),
      device: z.string().optional(),
      emulator: z.string().optional(),
      worktree: z.string().optional()
    })
    .superRefine((value, ctx) => {
      if (value.op === 'reset') {
        if (value.package) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['package'],
            message: 'package is not allowed for reset'
          })
        }
        if (value.permission) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['permission'],
            message: 'permission is not allowed for reset'
          })
        }
        return
      }
      if (!value.package) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['package'],
          message: 'package is required for grant/revoke'
        })
      }
      if (!value.permission) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['permission'],
          message: 'permission is required for grant/revoke'
        })
      }
    })
)

export const AxParams = lazyZodSchema(() =>
  z.object({
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const OpenUrlParams = lazyZodSchema(() =>
  z.object({
    url: z.string().refine((value) => parseEmulatorUrl(value) === value, {
      message: 'url must be a full link with a scheme and no spaces, such as myapp://path'
    }),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const ScreenshotParams = AxParams

export const ReadCaptureParams = lazyZodSchema(() =>
  z.object({
    captureId: z.string().uuid(),
    offset: z.number().int().min(0),
    length: z.number().int().min(1).max(EMULATOR_CAPTURE_CHUNK_BYTES)
  })
)

export const LogcatParams = lazyZodSchema(() =>
  z.object({
    lines: z.number().int().positive().optional(),
    filters: z.array(z.string()).optional(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const AddFileParams = lazyZodSchema(() =>
  z.object({
    path: z.string().refine((value) => isRuntimePathAbsolute(value), {
      message: 'path must be absolute'
    }),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const AttachParams = lazyZodSchema(() =>
  z.object({
    userInitiated: z.boolean().optional(),
    gpu: z.enum(ANDROID_GPU_MODES).optional(),
    device: z.string().optional(),
    /** Request the paired video transport when the host advertises Android streaming. */
    pairedAndroidVideo: z.boolean().optional(),
    backend: z.enum(['ios', 'android']).optional(),
    worktree: z.string().optional(),
    focus: z.boolean().optional(),
    /** Open the emulator tab in its own split; a tab that is already open stays where it is. */
    split: z
      .object({
        terminal: z.string().optional(),
        /** `terminal` is the caller's own, not one it named: beside it when it can be found. */
        callerTerminal: z.boolean().optional(),
        direction: z.enum(['horizontal', 'vertical']).optional()
      })
      .optional()
  })
)

export const KillParams = lazyZodSchema(() =>
  z.object({
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional(),
    /** Also close the emulator tabs of the workspaces using the device; refused if one is pinned. */
    closeTab: z.boolean().optional()
  })
)

export const CloseEmulatorTabParams = lazyZodSchema(() =>
  z
    .object({ worktree: z.string().optional(), tab: z.string().optional() })
    .refine((value) => value.worktree || value.tab, { message: 'worktree or tab is required' })
)

export const ShutdownParams = lazyZodSchema(() =>
  KillParams.extend({
    managedOnly: z.boolean().optional(),
    /** With managedOnly: stop the workspace's session only while it is still on this device, so a caller
     *  never stops a session someone else switched it to. Older servers drop it. */
    activeDevice: z.string().optional()
  })
)

export const ListParams = WorktreeParam

export const EmulatorUnregisterActiveParams = lazyZodSchema(() =>
  z.object({ worktree: z.string().optional() }).partial()
)

export const EmulatorListDevicesParams = lazyZodSchema(() =>
  z.object({ worktree: z.string().optional(), includeShared: z.boolean().optional() }).partial()
)

export const EmulatorAvailabilityParams = lazyZodSchema(() =>
  z.object({ worktree: z.string().optional() }).partial()
)

export const EmulatorListSimulatorsParams = lazyZodSchema(() =>
  z.object({ worktree: z.string().optional() }).partial()
)

export const SharedAndroidScreenParams = lazyZodSchema(() =>
  z.object({ device: z.string(), screenOn: z.boolean().nullable() })
)
export const SharedAndroidDeviceParams = lazyZodSchema(() => z.object({ device: z.string() }))
export const PublishAndroidDeviceParams = lazyZodSchema(() =>
  z.object({
    name: z.string().trim().min(1).max(96),
    backend: z.enum(['android', 'ios']).optional(),
    apkInstall: z.boolean().optional(),
    ownerHost: z.string().trim().min(1).max(253).optional()
  })
)
export const SharedAndroidButtonParams = lazyZodSchema(() =>
  z.object({ device: z.string(), key: z.literal('home') })
)

export const AndroidApkUploadParams = lazyZodSchema(() =>
  z.object({ device: z.string().min(1), id: z.uuid(), part: AndroidApkPart })
)
export const AndroidApkReceiptParams = lazyZodSchema(() =>
  z.object({ device: z.string(), request: z.uuid(), error: z.string().max(1024).optional() })
)

export const AndroidProjectParams = lazyZodSchema(() =>
  z.object({
    workspace: z.string().min(1).max(4096),
    project: z.string().min(1).max(1024).optional()
  })
)
export const AndroidProjectOpenParams = lazyZodSchema(() =>
  AndroidProjectParams.extend({
    device: z.string().min(1)
  })
)

export const EmulatorRepairInputParams = lazyZodSchema(() =>
  z.object({
    /** The device the user confirmed; the host refuses when the workspace has moved to another. */
    device: z.string(),
    worktree: z.string()
  })
)

export const EmulatorKeyboardParams = lazyZodSchema(() =>
  z.object({
    action: z.enum(['status', 'toggle-software', 'connect-hardware', 'disconnect-hardware']),
    device: z.string(),
    worktree: z.string()
  })
)
