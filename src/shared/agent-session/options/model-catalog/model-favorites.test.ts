import { describe, expect, it } from 'vitest'
import {
  favoriteRows,
  favoritesFirst,
  moveFavoriteModel,
  toggleFavoriteModel
} from './model-favorites'

const models = [{ value: 'a' }, { value: 'b' }, { value: 'c' }, { value: 'd' }]

describe('toggleFavoriteModel', () => {
  it('appends a new star at the end', () => {
    expect(toggleFavoriteModel(['c'], 'd')).toEqual(['c', 'd'])
  })
  it('removes an existing star', () => {
    expect(toggleFavoriteModel(['c', 'a'], 'c')).toEqual(['a'])
  })
  it('re-adding after an unstar lands at the end', () => {
    expect(toggleFavoriteModel(toggleFavoriteModel(['c', 'a'], 'c'), 'c')).toEqual(['a', 'c'])
  })
})

describe('favoritesFirst', () => {
  it('puts starred rows first in starred order and keeps the rest', () => {
    expect(favoritesFirst(models, ['d', 'b']).map((m) => m.value)).toEqual(['d', 'b', 'a', 'c'])
  })
  it('skips stale ids', () => {
    expect(favoritesFirst(models, ['gone', 'c']).map((m) => m.value)).toEqual(['c', 'a', 'b', 'd'])
  })
})

describe('favoriteRows', () => {
  it('returns starred rows only, in starred order', () => {
    expect(favoriteRows(models, ['c', 'gone', 'a']).map((m) => m.value)).toEqual(['c', 'a'])
  })
})

describe('moveFavoriteModel', () => {
  it('moves an id down and clamps the target', () => {
    expect(moveFavoriteModel(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c'])
    expect(moveFavoriteModel(['a', 'b', 'c'], 'a', 99)).toEqual(['b', 'c', 'a'])
  })
  it('moves an id up', () => {
    expect(moveFavoriteModel(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
  })
  it('ignores ids that are not starred', () => {
    expect(moveFavoriteModel(['a', 'b'], 'zzz', 0)).toEqual(['a', 'b'])
  })
})
