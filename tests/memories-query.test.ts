import { describe, it, expect } from 'vitest'
import {
  groupMemoriesByPrompt, PERSONALITY_PROMPTS, PROMPT_QUESTION,
} from '@/lib/db/queries/memories'
import type { Story } from '@/lib/db/repos'

function story(over: Partial<Story>): Story {
  return {
    id: 'id', tenantId: 't', subjectType: 'PERSON', subjectId: 'p',
    prompt: 'LIKE', title: null, bodyText: 'body', audioR2Key: null, transcript: null,
    authorUserId: null, aboutYear: null, isUncertain: false,
    createdAt: new Date(), createdBy: null, updatedAt: new Date(),
    deletedAt: null, deletedBy: null, ...over,
  } as Story
}

const MEMBER = { userId: 'u1', role: 'MEMBER' as const }
const CURATOR = { userId: 'u9', role: 'CURATOR' as const }

describe('groupMemoriesByPrompt', () => {
  it('marks an entry editable for its author and for a curator, not for others', () => {
    const stories = [story({ id: 'a', authorUserId: 'u1' }), story({ id: 'b', authorUserId: 'u2' })]
    const asMember = groupMemoriesByPrompt(stories, new Map(), ['LIKE'], MEMBER)
    expect(asMember[0].entries.map((e) => e.canEdit)).toEqual([true, false])
    const asCurator = groupMemoriesByPrompt(stories, new Map(), ['LIKE'], CURATOR)
    expect(asCurator[0].entries.map((e) => e.canEdit)).toEqual([true, true])
  })

  it('returns every requested prompt even when nothing was written', () => {
    const groups = groupMemoriesByPrompt([], new Map(), PERSONALITY_PROMPTS, MEMBER)
    expect(groups.map((g) => g.prompt)).toEqual(['LIKE', 'FUN', 'SAYING'])
    expect(groups.every((g) => g.entries.length === 0)).toBe(true)
    expect(groups[0].question).toBe(PROMPT_QUESTION.LIKE)
  })

  it('files each entry under its own prompt and ignores prompts not asked for', () => {
    const groups = groupMemoriesByPrompt([
      story({ id: 'a', prompt: 'LIKE', bodyText: 'laughs' }),
      story({ id: 'b', prompt: 'FUN', bodyText: 'fishes' }),
      story({ id: 'c', prompt: 'STORY', bodyText: 'long one' }),
    ], new Map(), PERSONALITY_PROMPTS, MEMBER)
    expect(groups.find((g) => g.prompt === 'LIKE')!.entries.map((e) => e.id)).toEqual(['a'])
    expect(groups.find((g) => g.prompt === 'FUN')!.entries.map((e) => e.id)).toEqual(['b'])
    expect(groups.some((g) => g.prompt === 'STORY')).toBe(false)
  })

  it('resolves the byline from the author map and leaves it null when unknown', () => {
    const groups = groupMemoriesByPrompt([
      story({ id: 'a', authorUserId: 'u1' }),
      story({ id: 'b', authorUserId: 'u2' }),
    ], new Map([['u1', 'Aunt Mary']]), ['LIKE'], MEMBER)
    expect(groups[0].entries.map((e) => e.authorName)).toEqual(['Aunt Mary', null])
  })

  it('reports an audio entry as having audio and carries its transcript', () => {
    const groups = groupMemoriesByPrompt(
      [story({ audioR2Key: 'k/1.webm', transcript: 'that is about the size of it' })],
      new Map(), ['LIKE'], MEMBER)
    expect(groups[0].entries[0]).toMatchObject({
      hasAudio: true, transcript: 'that is about the size of it',
    })
  })

  it('carries the uncertainty flag and the year through', () => {
    const groups = groupMemoriesByPrompt(
      [story({ isUncertain: true, aboutYear: 1961 })], new Map(), ['LIKE'], MEMBER)
    expect(groups[0].entries[0]).toMatchObject({ isUncertain: true, aboutYear: 1961 })
  })
})
