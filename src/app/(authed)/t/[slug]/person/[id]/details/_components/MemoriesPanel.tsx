import type { PromptGroup } from '@/lib/db/queries/memories'
import { MemoryForm } from './MemoryForm'
import styles from './panels.module.css'

// A server component over PromptGroup[]. Used by both the Personality and
// Stories tabs — the prompts differ (PERSONALITY_PROMPTS vs STORY_PROMPTS),
// the rendering does not.
export function MemoriesPanel({ groups, slug, personId, isRemoved }: {
  groups: PromptGroup[]; slug: string; personId: string; isRemoved: boolean
}) {
  return (
    <section>
      {/* Every group renders, including empty ones. A prompt nobody has
          answered still asks its question — that empty state is the
          feature, not a fallback. */}
      {groups.map((group) => (
        <div key={group.prompt} className={styles.promptGroup}>
          <h2 className={styles.prompt}>{group.question}</h2>

          {group.entries.map((entry) => (
            <div key={entry.id} className={styles.entry}>
              {entry.title && <h3 className={styles.entryTitle}>{entry.title}</h3>}
              {entry.hasAudio && (
                // Playback is a later project. Until then a recording is
                // announced, and its transcript is shown ONLY when there's
                // no typed body to show instead — do NOT build a player here.
                <p className={styles.audioNote}>A recording is attached to this entry.</p>
              )}
              {/* body first, transcript only as a fallback: an audio-ingest
                  acceptance always has both (the reviewed/edited text in
                  body, the full raw recording in transcript, kept for
                  provenance) — showing transcript ahead of body would
                  silently discard the reviewer's edit AND surface whatever
                  the recording happened to say verbatim, unencrypted,
                  including a contact detail spoken aloud. `entry.body` is
                  always a string (never null — see memories.ts's `?? ''`),
                  so this must be `||`, not `??`: an emptied-out body (the
                  reviewer cleared the text before accepting) needs to fall
                  through to the transcript too, not render blank. */}
              <p className={styles.entryBody}>{entry.body || entry.transcript}</p>
              <p className={styles.byline}>
                {entry.authorName && <>— {entry.authorName}</>}
                {entry.aboutYear && <> · about {entry.aboutYear}</>}
                {entry.isUncertain && <span className={styles.pill}>not certain</span>}
              </p>

              {/* canEdit is Task 4's mayEditStory result — the same rule
                  _assertMayEditStory enforces server-side. This only stops a
                  user reaching a dead end; the server check is the boundary,
                  so it is never re-derived here. */}
              {!isRemoved && entry.canEdit && (
                <details className={styles.entryEdit}>
                  <summary className={styles.entryEditSummary}>Edit</summary>
                  <div className={styles.entryEditBody}>
                    {/* Keyed on the entry's own seed values (the same
                        precedent InfoPanel sets for EditFactForm, and for the
                        same reason) so a disclosure left open across a save
                        remounts with the fresh text instead of showing what
                        was there before the edit. */}
                    <MemoryForm
                      key={`${entry.title ?? ''}|${entry.body}|${entry.aboutYear ?? ''}|${entry.isUncertain}`}
                      mode="edit"
                      slug={slug}
                      personId={personId}
                      prompt={group.prompt}
                      storyId={entry.id}
                      defaultTitle={entry.title}
                      defaultBody={entry.body}
                      defaultAboutYear={entry.aboutYear}
                      defaultIsUncertain={entry.isUncertain}
                    />
                  </div>
                </details>
              )}
            </div>
          ))}

          {!isRemoved && (
            <details className={styles.addDisclosure}>
              <summary className={styles.invite}>
                {group.entries.length === 0
                  ? "Nobody's written one down yet. Add the first"
                  : 'Add another'}
              </summary>
              <div className={styles.addBody}>
                <MemoryForm slug={slug} personId={personId} prompt={group.prompt} />
              </div>
            </details>
          )}
        </div>
      ))}
    </section>
  )
}
