// The channels and groups a bot's results can go to, for its owner to pick from.
import type { ChatAppSource } from '../../connectors/chat-app-registry'

export type BotResultPlace = {
  ref: string
  app: ChatAppSource
  name: string
  /** The workspace, server or connection it is in, to tell two of one app apart. */
  workspace?: string
  /** The bot isn't in it yet and joins when it posts. */
  joins?: true
}

export type BotResultPlaces = {
  /** Null: this host's Orca Cloud can't list its apps' channels, so one is typed or pasted. */
  places: BotResultPlace[] | null
  /** Apps that couldn't list all they were asked for. */
  failed?: ChatAppSource[]
  /** Apps with more than they listed. */
  more?: ChatAppSource[]
  /** The saved place: `gone` once its app refuses a post there; absent while nobody can say. */
  saved?: SavedResultPlace
}

export type SavedResultPlace = { gone: true } | { name?: string }
