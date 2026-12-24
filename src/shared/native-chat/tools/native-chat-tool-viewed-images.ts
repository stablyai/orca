import {
  getRuntimePathBasename,
  isRuntimePathAbsolute
} from '../../file-access/cross-platform-path'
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

const NO_IMAGES: NativeChatImageRefBlock[] = []

/** The raster image a file-read tool names. A shell read (Codex's `cat x.png`) and an SVG read hand
 *  the agent text, not a picture; hosts read only absolute paths. */
function nativeChatToolImageReadPath(
  call: Pick<NativeChatToolCallBlock, 'name' | 'input' | 'mcpIdentity'>
): string | null {
  if (
    nativeChatToolCategory(call.name, call.mcpIdentity) !== 'read' ||
    nativeChatFullCommand(call.input) !== null
  ) {
    return null
  }
  const path = toolFilePath(call.input)
  return path !== null && isRuntimePathAbsolute(path) && isRasterImagePath(path) ? path : null
}

/** Keep one slot per successful raster read path, preferring the latest saved result for that file. */
export function nativeChatToolRunViewedImages(
  blocks: readonly NativeChatBlock[]
): NativeChatImageRefBlock[] {
  // Most runs show no images, so they skip pairing.
  if (
    !blocks.some(
      (block) =>
        isToolCallBlock(block) &&
        (Boolean(block.outputImagePaths?.length) || nativeChatToolImageReadPath(block) !== null)
    )
  ) {
    return NO_IMAGES
  }
  const slots = new Map<string, string | undefined>()
  let hasReplacement = false
  for (const { call, result } of pairToolBlocks(blocks)) {
    if (!call) {
      continue
    }
    const path = nativeChatToolImageReadPath(call)
    if (path === null) {
      // A pathless output must keep its own slot even when a read names the same file.
      call.outputImagePaths?.forEach((stored) => slots.set(stored, stored))
    } else if (nativeChatToolLineLabel(call, result).verb === 'read') {
      if (slots.get(path) !== path) {
        const saved = call.outputImagePaths?.find(Boolean) ?? slots.get(path)
        slots.set(path, saved)
        hasReplacement ||= saved !== undefined && saved !== path
      }
    }
  }
  if (!hasReplacement) {
    return Array.from(slots.keys(), (path) => ({ type: 'image-ref', path }))
  }
  const images = new Map<string, NativeChatImageRefBlock>()
  for (const [source, saved = source] of slots) {
    images.set(saved, {
      type: 'image-ref',
      path: saved,
      // Every saved image is called `image`; its tile shows the name of the file that was read.
      ...(saved === source ? {} : { alt: getRuntimePathBasename(source) })
    })
  }
  return Array.from(images.values())
}
