const HEARTBEAT = '<heartbeat>'
const AUTOMATION_ID = '<automation_id>'
const MESSAGE = '<message>'
const MESSAGE_END = '</message>'
const HEARTBEAT_END = '</heartbeat>'

// Imported Codex runs can use a tagged decision or put it on its own line without closing tags.
const HEARTBEAT_HEADER =
  /^(?:<heartbeat>\s*)?<automation_id>[ \t]*[\w.:-]{1,128}(?:<\/automation_id>\s*|\s+)(?:<decision>\s*(NOTIFY|DONT_NOTIFY)\s*<\/decision>|(NOTIFY|DONT_NOTIFY)(?=\s|<message>|$))/

export function codexHeartbeatDisplayText(text: string, running: boolean): string | null {
  const trimmed = text.trimStart()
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

  const tail = trimmed.slice(header[0].length).trimStart()
  const taggedMessage = tail.startsWith(MESSAGE)
  const content = taggedMessage ? tail.slice(MESSAGE.length) : tail
  const footer = taggedMessage && content.includes(MESSAGE_END) ? MESSAGE_END : HEARTBEAT_END
  const end = content.indexOf(footer)
  const message = end === -1 ? content : content.slice(0, end)
  const trailing =
    end === -1
      ? ''
      : content
          .slice(end + footer.length)
          .trimStart()
          .replace(/^<\/heartbeat>\s*/, '')
  const decision = header[1] ?? header[2]
  return (
    [decision === 'NOTIFY' ? message.trim() : '', trailing].filter(Boolean).join('\n\n') || null
  )
}
