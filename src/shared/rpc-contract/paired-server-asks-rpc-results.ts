import type { PairedServerAskCard } from './paired-server-asks-params'

export type PairedServerAskRpcResults = {
  'pairedServerAsks.list': { cards: PairedServerAskCard[] }
}
