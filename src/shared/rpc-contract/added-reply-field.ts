/** `satisfies` this where a helper spreads a field onto a generic reply: its `T` return type hides that field. */
export type AddedReplyField<Reply, Field extends keyof Reply> = Required<Pick<Reply, Field>>
