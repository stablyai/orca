import { z } from 'zod'
import { FRAMES_ONLY, spec } from './plugin-host-method-spec'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** What a computer shows without running it: pictures, PDF, web pages, text and office documents. */
export const PLUGIN_ATTACHMENT_OPEN_EXTENSIONS: readonly string[] =
  'png jpg jpeg gif webp avif svg pdf html htm md markdown txt rtf csv doc docx odt xls xlsx ods ppt pptx odp'.split(
    ' '
  )

const attachmentOpenParams = lazyZodSchema(() =>
  z.strictObject({
    /** `local`, or `runtime:<environment>` for a paired server, as `workspace.list` names hosts. */
    hostId: z.string().min(1).max(512),
    /** The file's absolute path in that host's chat attachment store. */
    path: z.string().min(1).max(4096)
  })
)
/** `reason`, when not opened: the person said no, nobody could be asked (Orca's window hidden), or
 *  the system opener did not confirm it opened the copy. */
const attachmentOpenResult = lazyZodSchema(() =>
  z.object({
    opened: z.boolean(),
    reason: z.enum(['cancelled', 'consent-unavailable', 'not-confirmed']).optional()
  })
)

export const PLUGIN_ATTACHMENT_API = {
  'attachment.open': spec({
    summary:
      "Opens a file from a chat's attachment store, on this computer or a paired server, in the computer's default app. Only committed store files of up to 50 MB, and only pictures, PDF, HTML, Markdown, text, CSV and office documents. Orca asks the person first, naming the file and its computer, unless they always allowed the plugin; `opened` is false if they cancel. It reads the file through the store's own checks, keeps a private copy until it restarts, and opens that. Needs a click or key press in the frame; desktop app only.",
    since: 11,
    scope: 'desktop',
    capability: 'workspace:read',
    userActivation: true,
    mutation: true,
    surfaces: FRAMES_ONLY,
    params: attachmentOpenParams,
    result: attachmentOpenResult
  })
}
