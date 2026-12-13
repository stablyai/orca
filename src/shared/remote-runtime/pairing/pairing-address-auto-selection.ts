import { isTailnetIPv4Address } from '../../network/tailnet-address'

export type PairingNetworkInterface = {
  name: string
  address: string
  hasDefaultRoute?: boolean
  /** A VPN/TUN adapter: phones on the LAN usually cannot dial it, so a real adapter wins. */
  tunnel?: boolean
}

// Other VPNs (e.g. WARP) also use 100.64/10; macOS names every tunnel utunN, Tailscale included.
const TAILSCALE_INTERFACE_NAME_PATTERN = /^tailscale|^utun\d+$/i

/** A Tailscale address: reachable from a phone on the same tailnet across networks. */
export function isTailnetPairingInterface(iface: { name: string; address: string }): boolean {
  return isTailnetIPv4Address(iface.address) && TAILSCALE_INTERFACE_NAME_PATTERN.test(iface.name)
}

// Why: known bridge labels are host-local, while vEthernet needs positive route evidence because
// External Switch management adapters are reachable; subnets overlap real corporate LANs.
const VIRTUAL_BRIDGE_INTERFACE_PATTERN =
  /^(?:docker|podman|br-|virbr|vmnet|vboxnet|veth|v[ebz]-|lxcbr|lxdbr|incusbr|cni|flannel|cali|cilium|kube-|tunl|bridge)|\.cali(?:co)?$|VMware Network Adapter|VirtualBox Host-Only/i
const HYPER_V_INTERFACE_PATTERN = /^vEthernet /i
const HOST_LOCAL_HYPER_V_INTERFACE_PATTERN =
  /^vEthernet \((?:Default Switch|WSL(?: \(Hyper-V firewall\))?)\)$/i

export function isVirtualBridgeInterface(name: string, hasDefaultRoute?: boolean): boolean {
  if (HOST_LOCAL_HYPER_V_INTERFACE_PATTERN.test(name)) {
    return true
  }
  if (HYPER_V_INTERFACE_PATTERN.test(name)) {
    return hasDefaultRoute !== true
  }
  return VIRTUAL_BRIDGE_INTERFACE_PATTERN.test(name)
}

// Share QR and picker selection to avoid advertising a different address. Bridges remain manually selectable.
// Tunnels are a last resort (a phone on the same VPN can still dial one).
// Undefined omits direct addressing: Relay carries its own invite, while LAN-only pairing refuses.
export function selectAutoAdvertisedPairingAddress(
  interfaces: readonly PairingNetworkInterface[]
): string | undefined {
  const advertisable = interfaces.filter(
    (iface) => !isVirtualBridgeInterface(iface.name, iface.hasDefaultRoute)
  )
  return (
    advertisable.find(isTailnetPairingInterface)?.address ??
    advertisable.find((iface) => !iface.tunnel)?.address ??
    advertisable[0]?.address
  )
}
