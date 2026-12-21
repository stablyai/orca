import type { BoardTicket } from '../../packages/quibo/src/tickets/board-tickets'

export type NotionBoardResult =
  | { ok: true; tickets: BoardTicket[]; added: number; updated: number }
  | { ok: false; error: string; unmapped?: boolean }
