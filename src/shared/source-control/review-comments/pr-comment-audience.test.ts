import { expect, it } from 'vitest'
import type { PRComment } from '../../github/comments/comment-types'
import { filterPRCommentsByAudience, getPRCommentAudienceCounts } from './pr-comment-audience'

const comment = (author: string, id: number): PRComment => ({
  id,
  author,
  authorAvatarUrl: '',
  body: '',
  createdAt: '',
  url: '',
  // GitLab's REST notes never say an author is a bot.
  isBot: false
})

it('tells GitLab bots from people by the usernames GitLab gives them', () => {
  const bots = [
    'project_278964_bot_a44a6004d54561964ed6be5d8622be4b',
    'project_123_bot1',
    'group_123_bot_4ffca233d8298ea1',
    'service_account_group_60717473_4ffca233d8298ea1',
    'GitLabDuo'
  ]
  const people = ['mdangelo6', 'project_manager', 'group_123_robotics', 'service_desk_amy']
  const comments = [...bots, ...people].map(comment)

  expect(filterPRCommentsByAudience(comments, 'bot').map(({ author }) => author)).toEqual(bots)
  expect(filterPRCommentsByAudience(comments, 'human').map(({ author }) => author)).toEqual(people)
  expect(getPRCommentAudienceCounts(comments)).toEqual({ all: 9, human: 4, bot: 5 })
})
