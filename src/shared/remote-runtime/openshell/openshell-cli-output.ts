// Parsers for OpenShell 0.1.x human-readable CLI output, which has no JSON mode.

export type OpenShellGatewayStatus = {
  gateway: string
  server: string
  connected: boolean
  version: string
}

export type OpenShellGateway = {
  name: string
  endpoint: string
  active: boolean
}

// Colour is off when stdout is not a terminal, but a forced FORCE_COLOR must not break parsing.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

function lines(text: string): string[] {
  return text.replace(ANSI, '').split(/\r?\n/)
}

/** Reads `openshell status`; null when it names no gateway. */
export function parseOpenShellStatus(text: string): OpenShellGatewayStatus | null {
  const fields = new Map<string, string>()
  for (const line of lines(text)) {
    const match = /^\s*([A-Za-z]+):\s*(.+?)\s*$/.exec(line)
    if (match) {
      fields.set(match[1]!.toLowerCase(), match[2]!)
    }
  }
  const gateway = fields.get('gateway')
  if (!gateway) {
    return null
  }
  return {
    gateway,
    server: fields.get('server') ?? '',
    connected: /^connected\b/i.test(fields.get('status') ?? ''),
    version: fields.get('version') ?? ''
  }
}

/** Reads the `openshell gateway list` table; `*` marks the active gateway. */
export function parseOpenShellGatewayList(text: string): OpenShellGateway[] {
  const gateways: OpenShellGateway[] = []
  for (const line of lines(text)) {
    const match = /^\s*(\*)?\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s+(\S+:\/\/\S+)/.exec(line)
    if (match) {
      gateways.push({ name: match[2]!, endpoint: match[3]!, active: Boolean(match[1]) })
    }
  }
  return gateways
}
