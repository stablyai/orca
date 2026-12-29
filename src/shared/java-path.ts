// Monaco encodes Windows drive paths as /c:/... and the native picker returns C:\...
export function javaPathKey(path: string): string {
  return /^\/?[a-z]:[\\/]/i.test(path)
    ? path.replace(/^\//, '').replaceAll('\\', '/').toLowerCase()
    : path
}
