import { BlockList, isIP } from 'node:net'
import { isEligibleLocalCertificateHost } from '../browser/navigation/browser-url'

export type ProxyBypassTarget = {
  host: string
  port: number
}

// BlockList also recognizes expanded IPv6 addresses from the SOCKS front end.
const IMPLICIT_BYPASS_ADDRESSES = new BlockList()
IMPLICIT_BYPASS_ADDRESSES.addSubnet('127.0.0.0', 8, 'ipv4')
IMPLICIT_BYPASS_ADDRESSES.addAddress('::1', 'ipv6')
IMPLICIT_BYPASS_ADDRESSES.addSubnet('::ffff:127.0.0.0', 104, 'ipv6')
IMPLICIT_BYPASS_ADDRESSES.addSubnet('169.254.0.0', 16, 'ipv4')
IMPLICIT_BYPASS_ADDRESSES.addSubnet('fe80::', 10, 'ipv6')

// Chromium never proxies localhost, loopback or link-local unless `<-loopback>` subtracts them.
function matchesImplicitBypassRules(host: string): boolean {
  const family = isIP(host)
  return family === 0
    ? isEligibleLocalCertificateHost(host)
    : IMPLICIT_BYPASS_ADDRESSES.check(host, family === 4 ? 'ipv4' : 'ipv6')
}

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase()
  return stripTrailingDot(lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower)
}

// Bare hosts match exactly in Chromium rules and include subdomains in NO_PROXY.
// As in Chromium, the last matching rule wins (`<-loopback>` subtracts), then implicit rules apply.
export function matchesProxyBypassRules(
  target: ProxyBypassTarget,
  rules: string,
  style: 'chromium' | 'no-proxy'
): boolean {
  const host = normalizeHost(target.host)
  const implicit = matchesImplicitBypassRules(host)
  let end = rules.length
  while (end > 0) {
    const sep = rules.lastIndexOf(';', end - 1)
    const rule = rules
      .slice(sep + 1, end)
      .trim()
      .toLowerCase()
    end = sep
    if (rule.length === 0) {
      continue
    }
    const matched =
      rule === '<-loopback>' ? implicit : matchesBypassRule(host, target.port, rule, style)
    if (matched) {
      return rule !== '<-loopback>'
    }
  }
  return implicit
}

// Expands each NO_PROXY host into the exact and subdomain rules Chromium needs for the same match.
export function noProxyRulesForChromium(rules: string): string {
  return rules
    .split(';')
    .map((rule) => {
      const [, host = '', port = ''] = /^(?:\*?\.)?([^*:/[\]<>]+)(:\d+)?$/.exec(rule) ?? []
      return host && isIP(host) === 0 ? `${host}${port};*.${host}${port}` : rule
    })
    .join(';')
}

const SCHEME_PORTS: Record<string, string> = { http: '80', ws: '80', https: '443', wss: '443' }

function matchesBypassRule(
  host: string,
  port: number,
  rule: string,
  style: 'chromium' | 'no-proxy'
): boolean {
  if (rule === '*') {
    return true
  }
  if (rule === '<local>') {
    return !host.includes('.') && !host.includes(':')
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(rule)?.[1]
  const withoutScheme = scheme ? rule.slice(scheme.length + 3) : rule
  const cidr = /^\[?([0-9a-f:.]+)\]?\/(\d{1,3})$/.exec(withoutScheme)
  if (cidr) {
    return matchesCidr(host, cidr[1]!, Number(cidr[2]))
  }
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(withoutScheme)
  const hostPort = bracketed ? null : /^([^:]+):(\d+)$/.exec(withoutScheme)
  const ruleHost = bracketed?.[1] ?? hostPort?.[1] ?? withoutScheme
  // Tunnels carry host/port only, so schemes without an explicit port use their default port.
  const rulePort = bracketed?.[2] ?? hostPort?.[2] ?? (scheme ? SCHEME_PORTS[scheme] : undefined)
  if (scheme && rulePort === undefined) {
    return false
  }
  if (rulePort !== undefined && Number(rulePort) !== port) {
    return false
  }
  const ruleFamily = isIP(ruleHost)
  if (ruleFamily !== 0) {
    return matchesCidr(host, ruleHost, ruleFamily === 4 ? 32 : 128)
  }
  const pattern = stripTrailingDot(ruleHost.startsWith('.') ? `*${ruleHost}` : ruleHost)
  if (pattern.includes('*')) {
    // NO_PROXY also reads `.corp` and `*.corp` as the domain itself; Chromium does not.
    return (
      matchesHostGlob(host, pattern) ||
      (style === 'no-proxy' && pattern.startsWith('*.') && host === pattern.slice(2))
    )
  }
  return style === 'chromium' ? host === pattern : host === pattern || host.endsWith(`.${pattern}`)
}

const LINE_BREAK_PATTERN = /[\r\n\u2028\u2029]/

function matchesHostGlob(host: string, pattern: string): boolean {
  // Regex dots cannot span line breaks; reject hosts containing them when a wildcard must match.
  if (LINE_BREAK_PATTERN.test(host)) {
    return false
  }
  // The common leading wildcard is a literal suffix.
  if (pattern.startsWith('*') && !pattern.includes('*', 1)) {
    return host.endsWith(pattern.slice(1))
  }
  let hostIndex = 0
  let patternIndex = 0
  let starPatternIndex = -1
  let starHostIndex = 0
  while (hostIndex < host.length) {
    if (patternIndex < pattern.length && pattern.charCodeAt(patternIndex) === 0x2a) {
      starPatternIndex = patternIndex++
      starHostIndex = hostIndex
    } else if (
      patternIndex < pattern.length &&
      pattern.charCodeAt(patternIndex) === host.charCodeAt(hostIndex)
    ) {
      patternIndex++
      hostIndex++
    } else if (starPatternIndex !== -1) {
      patternIndex = starPatternIndex + 1
      hostIndex = ++starHostIndex
    } else {
      return false
    }
  }
  while (patternIndex < pattern.length && pattern.charCodeAt(patternIndex) === 0x2a) {
    patternIndex++
  }
  return patternIndex === pattern.length
}

function stripTrailingDot(host: string): string {
  return host.endsWith('.') ? host.slice(0, -1) : host
}

function matchesCidr(host: string, network: string, prefix: number): boolean {
  const family = isIP(network)
  if (family === 0 || isIP(host) !== family || prefix > (family === 4 ? 32 : 128)) {
    return false
  }
  const type = family === 4 ? 'ipv4' : 'ipv6'
  const range = new BlockList()
  range.addSubnet(network, prefix, type)
  return range.check(host, type)
}
