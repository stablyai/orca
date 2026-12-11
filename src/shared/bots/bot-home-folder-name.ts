export function isBotHomeFolderName(value: string): boolean {
  return (
    /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value)
  )
}
