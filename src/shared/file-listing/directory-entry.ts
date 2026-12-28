export type DirEntry = {
  name: string
  isDirectory: boolean
  isSymlink: boolean
  /** A direct link to a non-link folder in this same listing. Never an absolute path. */
  symlinkTargetName?: string
}
