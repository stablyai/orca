import { pluginChatLinkRequestSchema } from '../contributions/plugin-chat-link-contribution'
import type { PluginChatLinkHandlers } from './plugin-worker-orca-api'

/** Runs one `chatLink.request` against the worker's handlers. A part the worker left out answers
 *  null: every match is a link, with no card and no click action. */
export async function runPluginChatLinkHandler(
  table: ReadonlyMap<string, PluginChatLinkHandlers>,
  params: unknown,
  signal: AbortSignal
): Promise<unknown> {
  const request = pluginChatLinkRequestSchema.parse(params)
  const handlers = table.get(request.link)
  if (!handlers) {
    throw Object.assign(new Error(`no orca.chatLinks.handle for ${request.link}`), {
      code: 'unknown_method'
    })
  }
  const context = { workspaceId: request.workspaceId ?? null, signal }
  const text = request.text ?? ''
  switch (request.kind) {
    case 'resolve':
      return handlers.resolve ? handlers.resolve(request.texts ?? [], context) : null
    case 'card':
      return handlers.card ? handlers.card(text, context) : null
    case 'open':
      return handlers.open ? handlers.open(text, context) : null
    case 'press':
      return handlers.press ? handlers.press(text, request.button ?? '', context) : null
  }
}
