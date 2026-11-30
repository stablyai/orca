/** One hydrated desktop document writes only to the Store generation it opened. */
export type ProfileSessionOwner = {
  readonly profileId: string | undefined
  readonly generation: string
}
