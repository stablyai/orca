import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

export const desktopPickResult = lazyZodSchema(() =>
  z.union([
    z.strictObject({ kind: z.literal('cancelled') }),
    z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(65536) }),
    z.strictObject({
      kind: z.literal('image'),
      png: z.string().min(1).max(983040),
      width: z.number().int().positive().max(4096),
      height: z.number().int().positive().max(4096)
    })
  ])
)
export type DesktopPick = z.infer<typeof desktopPickResult>

const desktop = { since: 11, scope: 'desktop', surfaces: WORKER_ONLY } as const
export const PLUGIN_DESKTOP_API = {
  'desktop.availability': spec({
    ...desktop,
    summary:
      'Local desktop support. False on headless and remote hosts. OS privacy grants are checked at pick time. Keep a sidebar fallback.',
    capability: null,
    mutation: false,
    params: lazyZodSchema(() => z.strictObject({}).optional()),
    result: lazyZodSchema(() =>
      z.object({ shortcut: z.boolean(), pick: z.boolean(), floatingPanel: z.boolean() })
    )
  }),
  'desktop.pick': spec({
    ...desktop,
    summary:
      'Once per local desktop command, pass args.desktopActivation. On macOS 14+, grant Accessibility and Screen Recording even for element text so the helper can verify the target. The person picks element text, PNG (base64, up to 720 KiB) or local OCR text. Escape returns cancelled. No coordinates or files.',
    capability: 'desktop:pick',
    mutation: true,
    params: lazyZodSchema(() => z.strictObject({ activation: z.string().uuid() })),
    result: desktopPickResult
  }),
  'desktop.panelLoadFailed': spec({
    ...desktop,
    summary:
      'Check one instanceId from desktop.showPanel. A failed initial navigation is visible to the same plugin for 30 seconds or until lock, suspend or revocation. False includes startup, success, cancellation, ordinary close and unknown IDs. Retry only on user request with a fresh desktop activation.',
    capability: 'desktop:panel',
    mutation: false,
    params: lazyZodSchema(() => z.strictObject({ instanceId: z.string().min(1).max(64) })),
    result: lazyZodSchema(() => z.object({ failed: z.boolean() }))
  }),
  'desktop.showPanel': spec({
    ...desktop,
    summary:
      'Each invocation opens an independent isolated window for a declared HTML panel. Earlier drafts stay open until closed or revoked. Pass args.desktopActivation immediately or after a successful pick, before the command returns. Opening confirms presentation. Check desktop.panelLoadFailed for navigation failures. Match instanceId to panel.id in plugin.request handlers. Wait for a preview acknowledgement before discarding the selection.',
    capability: 'desktop:panel',
    mutation: true,
    params: lazyZodSchema(() =>
      z.strictObject({ activation: z.string().uuid(), panelId: z.string().min(1).max(256) })
    ),
    result: lazyZodSchema(() =>
      z.object({ opened: z.literal(true), instanceId: z.string().min(1).max(64) })
    )
  })
}
