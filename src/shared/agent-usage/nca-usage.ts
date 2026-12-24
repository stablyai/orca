export type NcaPlan = 'AP' | 'TP'

export type NcaUsedAmount =
  | { plan: NcaPlan; unit: 'quota'; amount: number; currency: string; period: string }
  | { plan: NcaPlan; unit: 'tokens'; amount: number; start?: string; end?: string }

export type NcaUsageSnapshot = {
  status: 'ok' | 'signed-out' | 'unavailable'
  updatedAt: number
  amounts: NcaUsedAmount[]
}
