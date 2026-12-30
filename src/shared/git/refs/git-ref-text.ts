// Git strips ASCII whitespace only. A no-break space can be part of a ref name.
export function trimGitSpace(text: string): string {
  return text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
}
