export function hexChannels(hex: string): number[] {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16))
}

export const toHex = (channels: number[]): string =>
  `#${channels.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`

export function compositeOver(fg: number[], bg: number[], alpha: number): number[] {
  return fg.map((value, index) => Math.round(value * alpha + bg[index] * (1 - alpha)))
}

export function channelsLuminance(channels: number[]): number {
  const [r, g, b] = channels.map((value) => {
    const unit = value / 255
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(a: number[], b: number[]): number {
  const [light, dark] = [channelsLuminance(a), channelsLuminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}
