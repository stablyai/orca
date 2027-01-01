/** `Reply` as an older host may send it: without `Key`, which this version's own type still requires. */
export type MayLack<Reply, Key extends keyof Reply> = Omit<Reply, Key> & Partial<Pick<Reply, Key>>
