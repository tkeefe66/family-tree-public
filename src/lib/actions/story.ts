import { runInTenant, wrapAction, ActionError, type ActionResult, type MemberCtx } from './context'
import { storyRepo, type Story, type StoryPrompt } from '@/lib/db/repos'
import { mayEditStory } from '@/lib/db/queries/story-permissions'
import { requireLivePerson } from './person'

export type AddStoryInput = {
  personId: string
  prompt: StoryPrompt
  title?: string
  bodyText: string
  aboutYear?: number
  isUncertain?: boolean
}

// mayEditStory and StoryViewer now live in db/queries/story-permissions.ts —
// tests/import-boundary.test.ts forbids src/lib/db/** importing
// src/lib/actions/**, and Task 4's query layer needs this same predicate, so
// it moved to the side that both layers are allowed to depend on (the same
// split the codebase already made for graph-guard: pure predicate in
// db/queries, throwing wrapper here next to the layer that owns ActionError).

export function _assertMayEditStory(story: Story, ctx: MemberCtx): void {
  if (mayEditStory(story, { userId: ctx.user.id, role: ctx.role })) return
  throw new ActionError('Only the person who wrote it, or a curator, can change this memory.')
}

export async function addStoryAction(
  slug: string, input: AddStoryInput,
): Promise<ActionResult<{ storyId: string }>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    const body = input.bodyText.trim()
    if (body === '') throw new ActionError('A memory needs something written in it.')
    await requireLivePerson(tx, input.personId)
    const row = await storyRepo.create(tx, {
      tenantId: ctx.tenantId,
      subjectType: 'PERSON',
      subjectId: input.personId,
      prompt: input.prompt,
      title: input.title?.trim() || null,
      bodyText: body,
      aboutYear: input.aboutYear ?? null,
      isUncertain: input.isUncertain ?? false,
      authorUserId: ctx.user.id,
      createdBy: ctx.user.id,
    })
    return { storyId: row.id }
  }))
}

export async function updateStoryAction(slug: string, input: {
  storyId: string; title?: string; bodyText?: string
  aboutYear?: number | null; isUncertain?: boolean
}): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    const existing = await storyRepo.get(tx, input.storyId)
    if (!existing || existing.deletedAt) throw new ActionError('That memory no longer exists.')
    // Authorization first, disclosure second. FINAL REVIEW: these two ran the
    // other way round, so a user with no business editing this memory at all
    // learned from the message which refusal they hit — "that person has been
    // removed from the tree" is a fact about the subject, handed out ahead of
    // the check that decides whether this caller may touch the row. An
    // inversion worth naming in a privacy feature, even with both refusals
    // landing on the same POST.
    _assertMayEditStory(existing, ctx)
    // Task 8b (R14): _addStory already refuses a removed subject via this
    // same check; update/remove did not, so a memory attached to a
    // taken-down (or ordinarily removed) person stayed editable by its
    // author after the read path stopped showing it to anyone else. Only for
    // a PERSON subject — requireLivePerson takes a personId, and a UNION or
    // NONE subject has no person to check.
    if (existing.subjectType === 'PERSON' && existing.subjectId) {
      await requireLivePerson(tx, existing.subjectId)
    }
    if (input.bodyText !== undefined && input.bodyText.trim() === '') {
      throw new ActionError('A memory needs something written in it.')
    }
    await storyRepo.update(tx, input.storyId, {
      ...(input.title !== undefined ? { title: input.title.trim() || null } : {}),
      ...(input.bodyText !== undefined ? { bodyText: input.bodyText.trim() } : {}),
      ...(input.aboutYear !== undefined ? { aboutYear: input.aboutYear } : {}),
      ...(input.isUncertain !== undefined ? { isUncertain: input.isUncertain } : {}),
    }, ctx.user.id)
    return null
  }))
}

export async function removeStoryAction(
  slug: string, input: { storyId: string },
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    const existing = await storyRepo.get(tx, input.storyId)
    if (!existing || existing.deletedAt) throw new ActionError('That memory no longer exists.')
    // Task 8b (R14) and the ordering note: see updateStoryAction above.
    _assertMayEditStory(existing, ctx)
    if (existing.subjectType === 'PERSON' && existing.subjectId) {
      await requireLivePerson(tx, existing.subjectId)
    }
    await storyRepo.softDelete(tx, input.storyId, ctx.user.id)
    return null
  }))
}
