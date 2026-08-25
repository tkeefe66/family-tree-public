import { inArray } from 'drizzle-orm'
import { appUser } from '../schema'
import type { TenantTx } from '../tenant'
import { storyRepo, takedownRepo, type Story, type StoryPrompt } from '../repos'
import { MASKED_DISPLAY_NAME } from '@/lib/domain/masked-name'
import { mayEditStory, type StoryViewer } from './story-permissions'

/** Personality asks the short, characterful questions; Stories asks the long
 *  one. Two lists over one table — the tab a memory appears under is decided
 *  by its prompt, not by a second storage location. */
export const PERSONALITY_PROMPTS: StoryPrompt[] = ['LIKE', 'FUN', 'SAYING']
export const STORY_PROMPTS: StoryPrompt[] = ['STORY']

export const PROMPT_QUESTION: Record<StoryPrompt, string> = {
  LIKE: 'What were they like?',
  FUN: 'What did they do for fun?',
  SAYING: 'Things they always said',
  STORY: 'A story about them',
}

export type MemoryEntry = {
  id: string
  title: string | null
  body: string
  authorName: string | null
  aboutYear: number | null
  isUncertain: boolean
  hasAudio: boolean
  transcript: string | null
  /** Whether THIS viewer may edit it — from mayEditStory, so the rendered
   *  control and the server's refusal cannot disagree. */
  canEdit: boolean
}

export type PromptGroup = { prompt: StoryPrompt; question: string; entries: MemoryEntry[] }

// One group per REQUESTED prompt, always — including prompts nobody has
// answered. The panel renders prompts, not rows: an unanswered prompt still
// shows its question and its invitation, which is the whole point of the
// design. Filtering empty groups out here would quietly remove the feature.
export function groupMemoriesByPrompt(
  stories: Story[], authorNames: Map<string, string>,
  prompts: StoryPrompt[], viewer: StoryViewer,
): PromptGroup[] {
  return prompts.map((prompt) => ({
    prompt,
    question: PROMPT_QUESTION[prompt],
    entries: stories.filter((s) => s.prompt === prompt).map((s) => ({
      id: s.id,
      title: s.title,
      body: s.bodyText ?? '',
      authorName: (s.authorUserId && authorNames.get(s.authorUserId)) || null,
      aboutYear: s.aboutYear,
      isUncertain: s.isUncertain,
      hasAudio: s.audioR2Key !== null,
      transcript: s.transcript,
      // The same predicate the action layer asserts with — see Task 3.
      canEdit: mayEditStory(s, viewer),
    })),
  }))
}

/** No `tenantId` parameter: it existed only to scope the membership join the
 *  byline mask used to run, and that join is gone (see below). Everything left
 *  here is scoped by RLS on `tx` — including the takedown lookup, so a
 *  takedown in another tree cannot decide what this page shows. */
export async function getMemoriesForPerson(
  tx: TenantTx, personId: string, prompts: StoryPrompt[], viewer: StoryViewer,
): Promise<PromptGroup[]> {
  const stories = await storyRepo.listForPerson(tx, personId)
  const authorIds = [...new Set(stories.map((s) => s.authorUserId).filter((v): v is string => v !== null))]
  const names = new Map<string, string>()
  if (authorIds.length > 0) {
    // app_user is an infra table with no tenant_id and no RLS (see schema.ts's
    // auth/infrastructure section), so this is a plain id lookup — the tenant
    // scoping that matters already happened when the stories were selected.
    //
    // FINAL REVIEW: the byline is masked under a live takedown, the same
    // decision (and the same string) tenantMembers applies to the member list.
    // storyRepo.listForPerson gates on the story's SUBJECT, so a story the
    // taken-down person WROTE ABOUT SOMEONE ELSE is not filtered by it at all
    // — their name was showing on other relatives' pages.
    //
    // Keyed on the AUTHOR'S USER ID via takedown.subject_user_id, not on
    // membership.linked_person_id as it first shipped. That join answered "no
    // linked person" for every taken-down MEMBER, because the cascade deletes
    // their membership row (actions/takedown.ts) — so the mask fired only for
    // a self-takedown curator, whose membership survives by design, and never
    // for the case a member's byline actually presents. The takedown row is
    // the authority (spec C3); it is also RLS-scoped on `tx`, which is what
    // replaces the join's explicit tenant term.
    const rows = await tx.select({
      id: appUser.id,
      displayName: appUser.displayName,
    })
      .from(appUser)
      .where(inArray(appUser.id, authorIds))
    const takenDown = await takedownRepo.liveForUsers(tx, authorIds)
    for (const r of rows) {
      names.set(r.id, takenDown.has(r.id) ? MASKED_DISPLAY_NAME : r.displayName)
    }
  }
  return groupMemoriesByPrompt(stories, names, prompts, viewer)
}
