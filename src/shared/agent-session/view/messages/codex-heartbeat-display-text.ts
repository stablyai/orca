const HEARTBEAT = '<heartbeat>'
const AUTOMATION_ID = '<automation_id>'
const MESSAGE_END = '</message>'
const HEARTBEAT_END = '</heartbeat>'

// Imported Codex runs can use a tagged decision or put it on its own line without closing tags.
const HEARTBEAT_HEADER =
  /^(?:<heartbeat>\s*)?<automation_id>[ \t]*[\w.:-]{1,128}(?:<\/automation_id>\s*|\s+)(?:<decision>\s*(NOTIFY|DONT_NOTIFY)\s*<\/decision>|(NOTIFY|DONT_NOTIFY)(?=\s|<message>|$))/

export function codexHeartbeatDisplayText(text: string, running: boolean): string | null {
  const trimmed = text.replace(/^(?:[ \t]*\r?\n)* {0,3}/, '')
  const envelope = trimmed.startsWith(HEARTBEAT) || trimmed.startsWith(AUTOMATION_ID)
  if (
    running &&
    trimmed &&
    (envelope || HEARTBEAT.startsWith(trimmed) || AUTOMATION_ID.startsWith(trimmed))
  ) {
    return null
  }
  if (!envelope) {
    return text
  }

  const header = HEARTBEAT_HEADER.exec(trimmed)
  if (!header) {
    return text
  }

  const tail = trimmed.slice(header[0].length)
  const messageTag = /^\s*<message>/.exec(tail)
  const content = messageTag ? tail.slice(messageTag[0].length) : tail
  const footer = messageTag && content.includes(MESSAGE_END) ? MESSAGE_END : HEARTBEAT_END
  const end = content.indexOf(footer)
  const message = end === -1 ? content : content.slice(0, end)
  const trailing =
    end === -1 ? '' : content.slice(end + footer.length).replace(/^\s*<\/heartbeat>/, '')
  const decision = header[1] ?? header[2]
  return (
    [decision === 'NOTIFY' ? message : '', trailing]
      .map((part) => part.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, ''))
      .filter((part) => part.trim().length > 0)
      .join('\n\n') || null
  )
}
