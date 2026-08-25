import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { storyRepo } from '@/lib/db/repos'
import { getUnionEditBundle } from '@/lib/db/queries/union'
import { getPersonBundleForDetails } from '@/lib/db/queries/profile'
import { inviteRepo } from '@/lib/invites/repo'
import { exportTenantGedcom } from '@/lib/gedcom/export'
import { _takedownPerson } from '@/lib/actions/takedown'
import { _softDeletePerson } from '@/lib/actions/person'
import { resetDomainTables } from './helpers/db'
import {
  seedTenantWithCurator, seedUnion, seedPerson, seedInvite, seedStory,
} from './helpers/fixtures'

// §3.6: four read paths deliberately ignore deleted_at, and a taken-down
// person's name reaches any MEMBER through them. Every test here uses a
// MEMBER-shaped fixture (seedTenantWithCurator's ctx is the actor performing
// the takedown, but the read paths below are exercised exactly as any member
// would reach them — none of the four is curator-gated) — a curator-only
// test cannot see the leak, because the whole finding is that MEMBERs can.
//
// Every path comes in a pair: one test proving the takedown case is hidden,
// one proving the ordinary-removal case is NOT — except stories, the one
// path gated on liveness rather than takedown, where hiding for ordinary
// removal too is the deliberate, correct behaviour (see storyRepo.listForPerson's
// own comment). For the other three, if the ordinary-removal test ever goes
// red, the fix filtered on liveness instead of takedown — see those
// functions' own comments for why that would be wrong.
describe('read paths under a live takedown', () => {
  beforeEach(resetDomainTables)

  it('the union page header omits a taken-down partner', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: partnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const view = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect(view!.partnerA?.id).not.toBe(partnerId)
    expect(view!.partnerB?.id).not.toBe(partnerId)
  })

  it('an ORDINARY soft delete still names the partner', async () => {
    // The other direction. cardFor is deliberately unfiltered so a union page
    // still names a removed partner — a blanket liveness filter here would
    // break ordinary soft-delete behaviour, which is why this needs a
    // takedown-aware exception rather than an isNull(deletedAt).
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: partnerId }))

    const view = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect([view!.partnerA?.id, view!.partnerB?.id]).toContain(partnerId)
  })

  it('the invites list omits a taken-down person from the As column', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    await seedInvite(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const invites = await inviteRepo.listForTenant(tenantId)
    expect(invites[0].personName).toBeNull()
  })

  it('the invites list names an ORDINARILY removed person', async () => {
    // The other direction for the widest of the four leaks: an ordinary
    // soft delete must not blank the "As" column, only a live takedown does.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    await seedInvite(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const invites = await inviteRepo.listForTenant(tenantId)
    expect(invites[0].personName).toBe('Anna')
  })

  it('stories are filtered by person liveness', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await seedStory(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    expect(await withTenant(tenantId, (tx) => storyRepo.listForPerson(tx, personId)))
      .toHaveLength(0)
  })

  it('an ORDINARY soft delete also hides stories (liveness gate, deliberate behaviour change)', async () => {
    // storyRepo.listForPerson is the ONE path in this file gated on
    // liveness rather than takedown — deliberately, per the brief. Unlike
    // the other three paths' ordinary-removal counterpart, this direction is
    // expected to also return empty: the details page renders the Stories/
    // Personality tab for an ordinarily-removed person exactly as for a live
    // one (getPersonBundleForDetails skips the deletedAt gate by design), so
    // this is a real behaviour change for ordinary soft delete, not the
    // closing of an already-unreachable path. It follows the identical
    // precedent set for contacts in 6c14fb4, for the same undo-safety
    // reasoning.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await seedStory(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    expect(await withTenant(tenantId, (tx) => storyRepo.listForPerson(tx, personId)))
      .toHaveLength(0)
  })

  it('getPersonBundleForDetails reports the takedown so the page can gate on it', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const out = await withTenant(tenantId, (tx) => getPersonBundleForDetails(tx, personId))
    expect(out.takenDown).toBe(true)
    expect(out.bundle).not.toBeNull()   // the curator's retract control needs it
  })

  it('getPersonBundleForDetails reports no takedown for an ORDINARY soft delete', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const out = await withTenant(tenantId, (tx) => getPersonBundleForDetails(tx, personId))
    expect(out.takenDown).toBe(false)
    expect(out.bundle).not.toBeNull()
  })

  it('GEDCOM export omits a taken-down person', async () => {
    // Covered by NO test today. snapshot.ts hands out unfiltered names and
    // child links, and only export.ts's id-map discipline keeps a removed
    // person out of the file. That discipline is exactly the kind of implicit
    // safety that a later refactor breaks silently. This test guards
    // behaviour that Task 8 does not change (see the Task 8 report), so it
    // is expected to pass before any of the above code exists too.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna', surname: 'Keefe' })
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const ged = await exportTenantGedcom(tenantId)
    expect(ged).not.toMatch(/Anna/)
  })

  it('GEDCOM export still names an ORDINARILY removed person\'s surviving relatives correctly '
    + '(sanity: the takedown case above is not vacuous)', async () => {
    // Not a leak test — ordinary soft delete already excludes a person from
    // GEDCOM (gatherSnapshot filters isNull(person.deletedAt) unconditionally
    // for both takedown and ordinary removal). This just confirms the export
    // still runs end-to-end and still emits an unrelated, live person's name,
    // so the "omits Anna" assertion above is verified against a file that
    // actually contains content rather than one that is empty for unrelated
    // reasons.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Bob', surname: 'Keefe' })
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    await seedPerson(tenantId, ctx.user.id, { given: 'Carol', surname: 'Keefe' })

    const ged = await exportTenantGedcom(tenantId)
    expect(ged).not.toMatch(/Bob/)
    expect(ged).toMatch(/Carol/)
  })
})
