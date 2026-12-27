/** Folder names match ignoring case, surrounding space, and compatible lookalikes. */
export function folderNameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}
