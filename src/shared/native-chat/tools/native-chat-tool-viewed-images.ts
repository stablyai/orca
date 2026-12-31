import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { isRasterImagePath } from '../../file-preview/file-preview-kind'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatImageRefBlock,
  type NativeChatToolCallBlock
} from '../native-chat-types'
import { nativeChatToolCategory } from './native-chat-tool-icon'
import { nativeChatFullCommand } from './native-chat-tool-input-text'
import { nativeChatToolLineLabel } from './native-chat-tool-line-label'
import { pairToolBlocks } from './native-chat-tool-pairs'
import { toolFilePath } from './native-chat-tool-summary'

/** View-only, so the saved copy never enters a stored message. */
export type NativeChatViewedImage = NativeChatImageRefBlock & {
  /** The copy a tool returned with `path`, to show only when `path` cannot be read. */
  fallbackPath?: string
}

const NO_IMAGES: NativeChatViewedImage[] = []

/** The raster image a file-read tool names. A shell read (Codex's `cat x.png`) and an SVG read hand
 *  the agent text, not a picture; hosts read only absolute paths. */
function nativeChatToolImageReadPath(
  call: Pick<NativeChatToolCallBlock, 'name' | 'input' | 'mcpIdentity'>
): string | null {
  if (
    nativeChatToolCategory(call.name, call.mcpIdentity, call.input) !== 'read' ||
    nativeChatFullCommand(call.input) !== null
  ) {
    return null
  }
  const path = toolFilePath(call.input)
  return path !== null && isRuntimePathAbsolute(path) && isRasterImagePath(path) ? path : null
}

/** Files a call's saved images under the field for its kind, however they were filed before its path arrived. */
export function nativeChatToolSavedImages(
  call: Parameters<typeof nativeChatToolImageReadPath>[0],
  paths: string[] | undefined
): Pick<NativeChatToolCallBlock, 'outputImagePaths' | 'readImagePaths'> {
  if (!paths?.length) {
    return {}
  }
  return nativeChatToolImageReadPath(call) === null
    ? { outputImagePaths: paths }
    : { readImagePaths: paths }
}

/** Keep one slot per successful raster read path, with the latest saved result for when that file cannot be read. */
export function nativeChatToolRunViewedImages(
  blocks: readonly NativeChatBlock[]
): NativeChatViewedImage[] {
  // Most runs show no images, so they skip pairing.
  if (
    !blocks.some(
      (block) =>
        isToolCallBlock(block) &&
        (Boolean(block.outputImagePaths?.length || block.readImagePaths?.length) ||
          nativeChatToolImageReadPath(block) !== null)
    )
  ) {
    return NO_IMAGES
  }
  const slots = new Map<string, string | undefined>()
  const keepSaved = (path: string) => slots.set(path, slots.get(path))
  for (const { call, result } of pairToolBlocks(blocks)) {
    if (!call) {
      continue
    }
    const path = nativeChatToolImageReadPath(call)
    if (path === null) {
      // Older hosts filed Grok's target_file attachments as reads.
      call.outputImagePaths?.forEach(keepSaved)
      call.readImagePaths?.forEach(keepSaved)
    } else if (nativeChatToolLineLabel(call, result).verb === 'read') {
      // Rows saved before `readImagePaths` hold a read's copy in `outputImagePaths`.
      const saved = (call.readImagePaths ?? call.outputImagePaths)?.find(Boolean)
      slots.set(path, saved ?? slots.get(path))
    }
  }
  return Array.from(slots, ([path, saved]) => ({
    type: 'image-ref',
    path,
    ...(saved && saved !== path ? { fallbackPath: saved } : {})
  }))
}
