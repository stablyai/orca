// Its own file: size-limited workers need this command without all WSL host texts.
export function wslSetVersion2Command(distro: string): string {
  return `wsl --set-version ${/^[\w.-]+$/.test(distro) ? distro : `"${distro}"`} 2`
}
