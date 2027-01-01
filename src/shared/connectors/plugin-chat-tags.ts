/** How an agent writes a person in a plugin's chat, `<@person:id|Name>`; `\|` in a table. Only read
 *  in such a chat: elsewhere it is ordinary text. */
export const PLUGIN_TAG = /(?<!\\)<(@person:([\w.%-]+)(?:\\?\|([^<>|\n]*))?)>/g

/** As in a web address, and with nothing that Markdown could read. */
export const pluginTagId = (id: string): string =>
  encodeURIComponent(id).replace(
    /[!'()*_~]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )

export const pluginTagsPlainText = (text: string): string =>
  text.replace(PLUGIN_TAG, (_tag, _body, _id, name?: string) => `@${name || 'user'}`)
