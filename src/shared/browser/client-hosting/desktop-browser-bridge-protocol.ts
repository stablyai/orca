/** An opted-in desktop serves a managed SSH host’s CLI browser requests. Both peers must advertise desktopBridge.v1; unsupported peers refuse with unavailable instead of hanging. */
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  BROWSER_CLIENT_AUTOMATION_RESULT_CHUNK_MAX_BYTES,
  BROWSER_CLIENT_AUTOMATION_STAGED_RESULT_MAX_BYTES
} from './browser-client-automation-protocol'
import { DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY } from './desktop-browser-bridge-file-transfer-protocol'

// Stay below the subscription's 32-unacknowledged-request bound, including on legacy fallback.
export const DESKTOP_BROWSER_BRIDGE_MAX_PENDING = 16
export const DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY = 'browser.desktopBridge.v1'
/** Send cancel only when negotiated: older desktops drop the whole attachment on unknown event types. */
export const DESKTOP_BROWSER_BRIDGE_CANCEL_CAPABILITY = 'browser.desktopBridge.cancel.v1'
/** Older desktops re-parse params and would drop expectUrl, so commands carrying it need this. */
export const DESKTOP_BROWSER_BRIDGE_EXPECT_URL_CAPABILITY = 'browser.desktopBridge.expect-url.v1'
/** Older desktops check expectUrl only before mouseClick's press, not before its release. */
export const DESKTOP_BROWSER_BRIDGE_MOUSE_CLICK_EXPECT_URL_CAPABILITY =
  'browser.desktopBridge.mouse-click-expect-url.v1'
/** Older desktops drop the whole attachment on a method they don't allow, so tab annotations need this. */
export const DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY =
  'browser.desktopBridge.tab-annotations.v1'
/** Same reason: pdf, network log, device/media/offline/geolocation emulation and page storage need this. */
export const DESKTOP_BROWSER_BRIDGE_PAGE_TOOLS_CAPABILITY = 'browser.desktopBridge.page-tools.v1'
/** Older desktops drop tab create's activate, so `tab create --focus` needs this. */
export const DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY =
  'browser.desktopBridge.tab-create-focus.v1'
/** Older desktops send a random per-launch bridgeClientId instead of their declared installation id. */
export const DESKTOP_BROWSER_BRIDGE_INSTANCE_ID_CAPABILITY = 'browser.desktopBridge.instance-id.v1'
export const DESKTOP_BROWSER_BRIDGE_CLOSE_BATCH_CAPABILITY = 'browser.desktopBridge.close-batch.v1'
/** What the desktop's attach stream claims on top of its ordinary client capabilities. */
export const DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES = [
  DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_CLOSE_BATCH_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_CANCEL_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_EXPECT_URL_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_MOUSE_CLICK_EXPECT_URL_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_PAGE_TOOLS_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_INSTANCE_ID_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY
] as const

export const DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE = 'desktop_browser_bridge_unavailable'
export const DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE = 'desktop_browser_bridge_ambiguous'
export const DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE = 'desktop_browser_bridge_not_forwarded'
export const DESKTOP_BROWSER_BRIDGE_SCOPE_CODE = 'desktop_browser_bridge_out_of_scope'
export const DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE = 'desktop_browser_bridge_unrouted'

export const DESKTOP_BROWSER_BRIDGE_SETTING_LABEL = 'Browser tab control'

/** The desktop also withholds the bridge while this host's pages browse from the desktop's own network. */
export const DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL = 'Settings › Browser › SSH workspaces'

export const DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE = `No Orca desktop is sharing its browser with this host. On your desktop, open this host's SSH settings and turn on "${DESKTOP_BROWSER_BRIDGE_SETTING_LABEL}", make sure ${DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL} is "SSH host" (and click "Use SSH host" next to this host if listed), and keep the host connected. The desktop needs an Orca version that supports it.`

export const DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD =
  'desktopBrowserBridge.setUnroutedStatus'

export const DesktopBrowserBridgeUnroutedReason = lazyZodSchema(() =>
  z.enum(['global', 'host', 'both'])
)
export type DesktopBrowserBridgeUnroutedReason = z.infer<typeof DesktopBrowserBridgeUnroutedReason>

export const DesktopBrowserBridgeSetUnroutedStatusParams = lazyZodSchema(() =>
  z.object({
    reason: DesktopBrowserBridgeUnroutedReason.nullable()
  })
)
export type DesktopBrowserBridgeSetUnroutedStatusParams = z.infer<
  typeof DesktopBrowserBridgeSetUnroutedStatusParams
>

export function desktopBrowserBridgeUnroutedMessage(
  reason?: DesktopBrowserBridgeUnroutedReason
): string {
  const prefix =
    "This host's browser tabs browse from your desktop's own network, so its orca CLI cannot use them. Your host permission is still on;"
  if (reason === 'global') {
    return `${prefix} set ${DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL} to "SSH host" to restore browser control.`
  }
  if (reason === 'host') {
    return `${prefix} under ${DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL}, click "Use SSH host" next to this host to restore browser control.`
  }
  if (reason === 'both') {
    return `${prefix} set ${DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL} to "SSH host" and click "Use SSH host" next to this host to restore browser control.`
  }
  return `${prefix} set ${DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL} to "SSH host" and, if this host is listed there, click "Use SSH host" to restore browser control.`
}

const PAGE_TOOLS_METHODS = [
  'browser.pdf',
  'browser.network',
  'browser.setDevice',
  'browser.setMedia',
  'browser.setOffline',
  'browser.geolocation',
  'browser.storage.local.get',
  'browser.storage.local.set',
  'browser.storage.local.clear',
  'browser.storage.session.get',
  'browser.storage.session.set',
  'browser.storage.session.clear'
] as const

/** Methods an older desktop refuses, mapped to the capability a desktop declares when it serves them. */
export const DESKTOP_BROWSER_BRIDGE_METHOD_CAPABILITIES: ReadonlyMap<string, string> = new Map([
  ['browser.tabCloseBatch', DESKTOP_BROWSER_BRIDGE_CLOSE_BATCH_CAPABILITY],
  ['browser.tabAnnotations', DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY],
  ['browser.upload', DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY],
  ['browser.download', DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY],
  ...PAGE_TOOLS_METHODS.map(
    (method) => [method, DESKTOP_BROWSER_BRIDGE_PAGE_TOOLS_CAPABILITY] as const
  )
])

/** Unlike the pre-1.4.225 arbitrary CLI relay, allow browser commands only: no desktop files, clipboard, cookies/headers, raw agent-browser, profile/identity changes or certificate bypass. Upload and download move the host's own files, never the desktop's. */
export const DESKTOP_BROWSER_BRIDGE_METHODS: ReadonlySet<string> = new Set([
  'browser.tabList',
  'browser.tabCurrent',
  'browser.tabShow',
  'browser.tabAnnotations',
  'browser.tabSwitch',
  'browser.tabCreate',
  'browser.tabClose',
  'browser.tabCloseBatch',
  'browser.goto',
  'browser.back',
  'browser.forward',
  'browser.reload',
  'browser.snapshot',
  'browser.screenshot',
  'browser.fullScreenshot',
  'browser.get',
  'browser.is',
  'browser.find',
  'browser.wait',
  'browser.eval',
  'browser.console',
  'browser.click',
  'browser.dblclick',
  'browser.fill',
  'browser.type',
  'browser.select',
  'browser.check',
  'browser.focus',
  'browser.clear',
  'browser.selectAll',
  'browser.hover',
  'browser.drag',
  'browser.scroll',
  'browser.scrollIntoView',
  'browser.highlight',
  'browser.keypress',
  'browser.keyboardInsertText',
  'browser.mouseMove',
  'browser.mouseDown',
  'browser.mouseUp',
  'browser.mouseClick',
  'browser.mouseWheel',
  'browser.viewport',
  'browser.dialogAccept',
  'browser.dialogDismiss',
  'browser.upload',
  'browser.download',
  ...PAGE_TOOLS_METHODS
])

/** Main asks the renderer, which owns the workspace-to-host map, what a host may reach. */
export type RemoteCliBrowserScopeQuery = {
  requestId: string
  environmentId: string
  workspaceId?: string
  pageId?: string
}

/** The workspace the host may use for this command, or null to refuse it. */
export type RemoteCliBrowserScopeReply = { requestId: string; workspaceId: string | null }

export function isDesktopBrowserBridgeMethod(method: string): boolean {
  return DESKTOP_BROWSER_BRIDGE_METHODS.has(method)
}

const Identity = lazyZodSchema(() => z.string().min(1).max(256))
const MAX_FORWARDED_PARAMS_BYTES = 1024 * 1024
const MAX_WORKSPACE_ID_LENGTH = 16 * 1024

export const DesktopBrowserBridgeAttachParams = lazyZodSchema(() =>
  z.object({
    bridgeClientId: Identity
  })
)

export const DesktopBrowserBridgeRequest = lazyZodSchema(() =>
  z.object({
    type: z.literal('request'),
    requestId: Identity,
    method: z.string().refine(isDesktopBrowserBridgeMethod, 'method is not forwarded'),
    /** How long orcad waits for this answer; the desktop never starts the command after it. */
    timeoutMs: z
      .number()
      .int()
      .positive()
      .max(60 * 60_000)
      .optional(),
    /** The workspace orcad resolved the caller's selector to; absent when it named none. */
    // Why longer than an identity: a worktree id embeds the repository's absolute path.
    workspaceId: z.string().min(1).max(MAX_WORKSPACE_ID_LENGTH).optional(),
    /** orcad accepts desktopBrowserBridge.resultChunk; older ones omit it and older desktops ignore it. */
    stagedResults: z.literal(true).optional(),
    params: z
      .record(z.string(), z.unknown())
      .refine(
        (value) => JSON.stringify(value).length <= MAX_FORWARDED_PARAMS_BYTES,
        'params exceed the forwarded size budget'
      )
  })
)
export type DesktopBrowserBridgeRequest = z.infer<typeof DesktopBrowserBridgeRequest>

export const DesktopBrowserBridgeEvent = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('ready'), attachmentId: Identity }),
    DesktopBrowserBridgeRequest,
    /** orcad stopped waiting for this request; the desktop must not start or continue it. */
    z.object({ type: z.literal('cancel'), requestId: Identity })
  ])
)
export type DesktopBrowserBridgeEvent = z.infer<typeof DesktopBrowserBridgeEvent>

const BridgeError = lazyZodSchema(() =>
  z.object({
    code: z.string().min(1).max(128),
    message: z.string().max(4096),
    data: z.unknown().optional()
  })
)

export const DesktopBrowserBridgeResultParams = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({
      attachmentId: Identity,
      requestId: Identity,
      ok: z.literal(true),
      result: z.unknown(),
      /** The value went ahead in resultChunk calls; result is null. */
      stagedResultBytes: z
        .number()
        .int()
        .positive()
        .max(BROWSER_CLIENT_AUTOMATION_STAGED_RESULT_MAX_BYTES)
        .optional()
    }),
    z.object({
      attachmentId: Identity,
      requestId: Identity,
      ok: z.literal(false),
      error: BridgeError
    })
  ])
)
export type DesktopBrowserBridgeResultParams = z.infer<typeof DesktopBrowserBridgeResultParams>

/** One piece of a result too large for a single frame, sent in order before the result. */
export const DesktopBrowserBridgeResultChunkParams = lazyZodSchema(() =>
  z.object({
    attachmentId: Identity,
    requestId: Identity,
    offset: z.number().int().nonnegative().max(BROWSER_CLIENT_AUTOMATION_STAGED_RESULT_MAX_BYTES),
    contentBase64: z
      .string()
      .min(1)
      .max(Math.ceil(BROWSER_CLIENT_AUTOMATION_RESULT_CHUNK_MAX_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/)
  })
)
export type DesktopBrowserBridgeResultChunkParams = z.infer<
  typeof DesktopBrowserBridgeResultChunkParams
>

// Routed tabs can still display local files; those remain off-limits to hosts.
// Allow chrome-error: so hosts can navigate away from failed loads.
const HOST_REACHABLE_DOCUMENT_PROTOCOLS = new Set([
  'http:',
  'https:',
  'about:',
  'blob:',
  'data:',
  'chrome-error:'
])

export function isHostReachableDocument(url: string): boolean {
  try {
    return HOST_REACHABLE_DOCUMENT_PROTOCOLS.has(new URL(url).protocol)
  } catch {
    return url === ''
  }
}
