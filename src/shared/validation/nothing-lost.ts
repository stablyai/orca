import { isRecord } from './record'

/** Whether `read` still has everything in `sent`. A schema leaves out what it doesn't know, or can't read. */
export function nothingLost(sent: unknown, read: unknown): boolean {
  if (Array.isArray(sent)) {
    return (
      Array.isArray(read) &&
      read.length === sent.length &&
      sent.every((each, at) => nothingLost(each, read[at]))
    )
  }
  return isRecord(sent)
    ? isRecord(read) && Object.keys(sent).every((key) => nothingLost(sent[key], read[key]))
    : Object.is(sent, read)
}
