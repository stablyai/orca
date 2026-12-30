/** RFC 2483 text/uri-list: CRLF-separated links; '#' lines are comments. */
export function uriListLinks(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
}
