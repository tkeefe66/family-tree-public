import {
  pgTable, pgEnum, uuid, text, boolean, timestamp, date, integer,
  doublePrecision, customType, index, uniqueIndex, primaryKey,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// `jsonb`, WITHOUT drizzle's second parse. Use this for every jsonb column;
// drizzle's own `jsonb()` is deliberately not imported into this file.
//
// node-pg already parses a jsonb column into a finished JS value (it
// registers a JSON parser for the jsonb type oid), so by the time drizzle
// sees the value there is nothing left to do. drizzle's built-in
// PgJsonb.mapFromDriverValue (node_modules/drizzle-orm/pg-core/columns/
// jsonb.js) nevertheless runs `JSON.parse` a SECOND time on anything that is
// still a string. A stored JSON *string* whose contents happen to be valid
// JSON therefore reads back as the wrong type: '1991' returns the number
// 1991, 'true' the boolean true, 'null' the value null. Only strings that
// are not themselves parseable ('abt 1850', '11 May 1923', '007') survive —
// which is exactly why every pre-existing fixture missed it.
//
// That silently broke undo: revision.old_value/new_value hold arbitrary
// column values, and undo.ts compares revision.new_value to the live column
// with strict JSON.stringify equality (the audit-dag F5 staleness guard).
// String-vs-number never matches, so undoing any edit to a bare-year date —
// the most common date form in genealogy — was permanently refused. The
// comparison is deliberately NOT loosened; the round-trip is fixed here
// instead, which also keeps the double-parsed value out of applyFieldUpdate
// and out of the append-only revision log.
//
// fromDriver is the identity because node-pg's parse is already correct and
// complete. The write path is unchanged — JSON.stringify, byte-identical to
// PgJsonb.mapToDriverValue — and getSQLType is still 'jsonb', so no
// migration is involved (drizzle-kit serializes a customType by its
// dataType string; see `bytea` above and drizzle/meta/*_snapshot.json).
export const jsonbValue = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'jsonb',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => value,
})

// ---- enums ----
export const dateQualifierEnum = pgEnum('date_qualifier', ['EXACT', 'ABOUT', 'BEFORE', 'AFTER', 'BETWEEN', 'UNKNOWN'])
export const datePrecisionEnum = pgEnum('date_precision', ['DAY', 'MONTH', 'YEAR'])
// Named sex_at_birth for historical reasons; it now holds gender. Renaming the
// column and type would touch schema, repos, queries, actions, GEDCOM,
// fixtures and a wide spread of tests for naming clarity alone — logged as
// deferred debt in the design spec rather than bundled into feature work.
export const sexEnum = pgEnum('sex_at_birth', [
  'M', 'F', 'NONBINARY', 'OTHER', 'UNDISCLOSED', 'U',
])
export const privacyOverrideEnum = pgEnum('privacy_override', ['DEFAULT', 'ALWAYS_HIDE', 'ALWAYS_SHOW'])
export const maritalStatusEnum = pgEnum('marital_status', [
  'SINGLE', 'MARRIED', 'PARTNERED', 'WIDOWED', 'DIVORCED', 'UNKNOWN',
])
export const nameTypeEnum = pgEnum('name_type', ['BIRTH', 'MARRIED', 'RELIGIOUS', 'NICKNAME', 'ANGLICIZED', 'ALTERNATE'])
export const unionTypeEnum = pgEnum('union_type', ['MARRIAGE', 'PARTNERSHIP', 'UNKNOWN'])
export const parentRelEnum = pgEnum('parent_relationship', ['BIOLOGICAL', 'ADOPTED', 'STEP', 'FOSTER', 'GUARDIAN', 'UNKNOWN'])
export const eventSubjectEnum = pgEnum('event_subject_type', ['PERSON', 'UNION'])
export const eventTypeEnum = pgEnum('event_type', ['BIRTH', 'DEATH', 'BURIAL', 'MARRIAGE', 'DIVORCE', 'IMMIGRATION', 'NATURALIZATION', 'RESIDENCE', 'MILITARY', 'OCCUPATION', 'EDUCATION', 'OTHER'])
export const sourceTypeEnum = pgEnum('source_type', ['DOCUMENT', 'PHOTO', 'ORAL', 'WEBSITE', 'RECORD'])
export const confidenceEnum = pgEnum('confidence', ['HIGH', 'MEDIUM', 'LOW', 'UNVERIFIED'])
export const membershipRoleEnum = pgEnum('membership_role', ['CURATOR', 'MEMBER'])
export const tenantStatusEnum = pgEnum('tenant_status', ['ACTIVE', 'SUSPENDED'])
// New values are APPENDED, never inserted. See drizzle/0007_gender_values.sql
// for what order drift costs under drizzle-kit push/introspect.
export const contactTypeEnum = pgEnum('contact_type', [
  'PHONE_MOBILE', 'PHONE_HOME', 'EMAIL', 'ADDRESS',
  'LINKEDIN', 'FACEBOOK', 'INSTAGRAM',
])
export const contactVisibilityEnum = pgEnum('contact_visibility', ['MEMBERS', 'CURATORS', 'SELF'])
export const storySubjectEnum = pgEnum('story_subject_type', ['PERSON', 'UNION', 'NONE'])
export const storyPromptEnum = pgEnum('story_prompt', ['LIKE', 'FUN', 'SAYING', 'STORY'])
export const recordingStatusEnum = pgEnum('recording_status', [
  'UPLOADED', 'TRANSCRIBING', 'EXTRACTING', 'READY_FOR_REVIEW', 'FAILED',
])
export const ingestTargetKindEnum = pgEnum('ingest_target_kind', ['STORY', 'CONTACT'])
export const ingestSuggestionStatusEnum = pgEnum('ingest_suggestion_status', ['PENDING', 'ACCEPTED', 'REJECTED'])
export const ingestConfidenceEnum = pgEnum('ingest_confidence', ['HIGH', 'MEDIUM', 'LOW'])

// ---- infrastructure tables (no RLS; repo-layer scoped) ----
export const tenant = pgTable('tenant', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdBy: uuid('created_by'),
  plan: text('plan').notNull().default('free'), // placeholder per brief §13
  // D24 (docs/DEFERRALS-single-user.md): an open invite link is a bearer
  // token with no address to bind it to. Closed by default for every tenant
  // created from 2026-08-23 onward; true only for tenants backfilled by the
  // migration that added this column — see
  // docs/superpowers/specs/2026-08-23-member-authority-cluster-design.md.
  // Not a curator-facing setting — never add a way to toggle this per tenant.
  legacyOpenInvites: boolean('legacy_open_invites').notNull().default(false),
  status: tenantStatusEnum('status').notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const appUser = pgTable('app_user', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  email: text('email').notNull().unique(),
  googleSub: text('google_sub').unique(),
  passwordHash: text('password_hash'),
  displayName: text('display_name').notNull(),
  // Proof of control of the inbox, and only that. Written when a magic link is
  // consumed (consuming one IS the proof) or when Google's ID token says
  // email_verified on the path that creates or links the account. A password
  // NEVER sets it: a password proves knowledge of a secret, not control of an
  // address.
  //
  // Nullable, and null on every row that predates this column — including the
  // production owner's. That is correct rather than a backfill we skipped: no
  // proof was ever recorded for them, and inventing one is exactly the lie the
  // INSERT grant in migration 0015 exists to make impossible.
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  // Platform-operator flag. Deliberately in NEITHER of app_user's grant
  // lists (drizzle/0015_app_user_column_grants.sql,
  // scripts/bootstrap-db.ts) — there is no app-reachable path that can set
  // this to true, ever. The only way is a manual UPDATE run with the
  // postgres role. Never add one.
  platformAdmin: boolean('platform_admin').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const membership = pgTable('membership', {
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  role: membershipRoleEnum('role').notNull().default('MEMBER'),
  linkedPersonId: uuid('linked_person_id'),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  invitedBy: uuid('invited_by'),
}, (t) => [
  uniqueIndex('membership_pk').on(t.tenantId, t.userId),
  // One person in the tree maps to at most one account. The self-identity
  // guards phase 1b hardened all key on "which person am I?", so two accounts
  // linked to the same person breaks them. acceptInvite checks this before
  // inserting, but that check is a read: two invites for the same person,
  // accepted at the same instant, both see "unclaimed" and both insert. Same
  // reasoning as the family_union CHECK in 0003_graph_integrity.sql — an
  // application-level guard is bypassable by any future writer, so the
  // invariant belongs at the storage layer.
  //
  // PARTIAL is load-bearing: linked_person_id is nullable and most members
  // legitimately have none, so an unconditional unique index would permit
  // exactly one unlinked member per tenant.
  uniqueIndex('membership_linked_person_unique')
    .on(t.tenantId, t.linkedPersonId)
    .where(sql`${t.linkedPersonId} IS NOT NULL`),
])

export const adminAudit = pgTable('admin_audit', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  actorId: uuid('actor_id').notNull().references(() => appUser.id),
  action: text('action').notNull(),
  // Nullable: a fleet-wide action (list every tenant) has no single target.
  // This table carries no RLS for exactly that reason — a row scoped to one
  // tenant would make a fleet-wide action's own audit entry unrepresentable.
  targetTenantId: uuid('target_tenant_id').references(() => tenant.id),
  detail: jsonbValue('detail'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('admin_audit_at_idx').on(t.at)])

// ---- shared column groups ----
const auditCols = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}
const softDeleteCols = {
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
}

// ---- domain tables (all RLS'd, all tenant_id NOT NULL) ----
export const person = pgTable('person', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  sexAtBirth: sexEnum('sex_at_birth').notNull().default('U'),
  privacyOverride: privacyOverrideEnum('privacy_override').notNull().default('DEFAULT'),
  // Nullable means "derive from the tree". Non-null means a human asserted it —
  // covering what derivation cannot know: a marriage whose spouse isn't in the
  // tree, or "single" as a positive fact rather than absent data. Same idiom as
  // privacyOverride above.
  maritalStatusOverride: maritalStatusEnum('marital_status_override'),
  notes: text('notes'),
  mergedIntoId: uuid('merged_into_id'),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('person_tenant_idx').on(t.tenantId, t.id)])

export const personName = pgTable('person_name', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  type: nameTypeEnum('type').notNull().default('BIRTH'),
  given: text('given'),
  middle: text('middle'),
  surname: text('surname'),
  suffix: text('suffix'),
  isPreferred: boolean('is_preferred').notNull().default(false),
  sourceId: uuid('source_id'),
  ...auditCols,
}, (t) => [index('person_name_tenant_idx').on(t.tenantId, t.personId)])

export const familyUnion = pgTable('family_union', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  partnerAId: uuid('partner_a_id').references(() => person.id),
  partnerBId: uuid('partner_b_id').references(() => person.id),
  type: unionTypeEnum('type').notNull().default('UNKNOWN'),
  isCurrent: boolean('is_current').notNull().default(true),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('family_union_tenant_idx').on(t.tenantId, t.id)])

export const childLink = pgTable('child_link', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  unionId: uuid('union_id').notNull().references(() => familyUnion.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  relationshipToParentA: parentRelEnum('relationship_to_parent_a').notNull().default('UNKNOWN'),
  relationshipToParentB: parentRelEnum('relationship_to_parent_b').notNull().default('UNKNOWN'),
  ...auditCols,
}, (t) => [
  index('child_link_tenant_union_idx').on(t.tenantId, t.unionId),
  index('child_link_tenant_person_idx').on(t.tenantId, t.personId),
])

export const place = pgTable('place', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  rawText: text('raw_text').notNull(),
  normalizedName: text('normalized_name'),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  country: text('country'),
  ...auditCols,
}, (t) => [index('place_tenant_idx').on(t.tenantId, t.id)])

export const event = pgTable('event', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  subjectType: eventSubjectEnum('subject_type').notNull(),
  subjectId: uuid('subject_id').notNull(),
  type: eventTypeEnum('type').notNull(),
  dateQualifier: dateQualifierEnum('date_qualifier').notNull().default('UNKNOWN'),
  datePrecision: datePrecisionEnum('date_precision').notNull().default('DAY'),
  dateStart: date('date_start'),
  dateEnd: date('date_end'),
  dateText: text('date_text'),
  placeId: uuid('place_id').references(() => place.id),
  // Immigration only: where the subject left FROM, distinct from `placeId`
  // (where they arrived). Nullable and unused by every other event type.
  fromPlaceId: uuid('from_place_id').references(() => place.id),
  description: text('description'),
  isPreferred: boolean('is_preferred').notNull().default(false),
  isUncertain: boolean('is_uncertain').notNull().default(false),
  sourceId: uuid('source_id'),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('event_tenant_subject_idx').on(t.tenantId, t.subjectType, t.subjectId)])

export const source = pgTable('source', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  type: sourceTypeEnum('type').notNull(),
  title: text('title').notNull(),
  citation: text('citation'),
  url: text('url'),
  mediaId: uuid('media_id'),
  confidence: confidenceEnum('confidence').notNull().default('MEDIUM'),
  ...auditCols,
}, (t) => [index('source_tenant_idx').on(t.tenantId, t.id)])

export const media = pgTable('media', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  r2Key: text('r2_key').notNull(),
  mime: text('mime').notNull(),
  originalFilename: text('original_filename'),
  caption: text('caption'),
  takenDateQualifier: dateQualifierEnum('taken_date_qualifier').notNull().default('UNKNOWN'),
  takenDatePrecision: datePrecisionEnum('taken_date_precision').notNull().default('DAY'),
  takenDateStart: date('taken_date_start'),
  takenDateEnd: date('taken_date_end'),
  takenDateText: text('taken_date_text'),
  uploadedBy: uuid('uploaded_by'),
  exif: jsonbValue('exif'),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('media_tenant_idx').on(t.tenantId, t.id)])

export const mediaTag = pgTable('media_tag', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  mediaId: uuid('media_id').notNull().references(() => media.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  boundingBox: jsonbValue('bounding_box'),
  taggedBy: uuid('tagged_by'),
  ...auditCols,
}, (t) => [index('media_tag_tenant_idx').on(t.tenantId, t.mediaId)])

export const story = pgTable('story', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  subjectType: storySubjectEnum('subject_type').notNull().default('NONE'),
  subjectId: uuid('subject_id'),
  title: text('title'),
  bodyText: text('body_text'),
  audioR2Key: text('audio_r2_key'),
  transcript: text('transcript'),
  authorUserId: uuid('author_user_id'),
  aboutYear: integer('about_year'),
  prompt: storyPromptEnum('prompt').notNull().default('STORY'),
  isUncertain: boolean('is_uncertain').notNull().default(false),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('story_tenant_idx').on(t.tenantId, t.id)])

export const recording = pgTable('recording', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  sourceId: uuid('source_id').notNull().references(() => source.id),
  audioR2Key: text('audio_r2_key').notNull(),
  durationSeconds: integer('duration_seconds'),
  status: recordingStatusEnum('status').notNull().default('UPLOADED'),
  transcript: text('transcript'),
  errorMessage: text('error_message'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('recording_tenant_person_idx').on(t.tenantId, t.personId)])

export const ingestSuggestion = pgTable('ingest_suggestion', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  recordingId: uuid('recording_id').notNull().references(() => recording.id),
  targetKind: ingestTargetKindEnum('target_kind').notNull(),
  proposedPayload: jsonbValue('proposed_payload').notNull(),
  resolvedPayload: jsonbValue('resolved_payload'),
  confidence: ingestConfidenceEnum('confidence').notNull(),
  status: ingestSuggestionStatusEnum('status').notNull().default('PENDING'),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('ingest_suggestion_tenant_recording_idx').on(t.tenantId, t.recordingId)])

export const contactMethod = pgTable('contact_method', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  type: contactTypeEnum('type').notNull(),
  valueEncrypted: bytea('value_encrypted').notNull(),
  valueHash: text('value_hash').notNull(),
  isPrimary: boolean('is_primary').notNull().default(false),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  visibility: contactVisibilityEnum('visibility').notNull().default('MEMBERS'),
  sourceId: uuid('source_id').references(() => source.id),
  exportOptOut: boolean('export_opt_out').notNull().default(false),
  suppressedAt: timestamp('suppressed_at', { withTimezone: true }),
  suppressedBy: uuid('suppressed_by'),
  addedBy: uuid('added_by'),
  ...auditCols,
}, (t) => [
  index('contact_tenant_person_idx').on(t.tenantId, t.personId),
  index('contact_tenant_hash_idx').on(t.tenantId, t.valueHash),
])

// Who revealed which contact, and when. Append-only for everyone including the
// owner (see the trigger in drizzle/0012_contact_access.sql): a log the people
// it audits can edit is not a log. Stores no value, so it needs no encryption —
// only the contact value is secret, and it stays in contact_method.
//
// Deliberately NOT in the revision table: a read is not a field change, and
// revision feeds both the Activity feed and undo.ts, neither of which should
// have to learn to skip a row type that is not an edit.
export const contactAccess = pgTable('contact_access', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  contactId: uuid('contact_id').notNull().references(() => contactMethod.id),
  // Nullable for the same reason revision.changed_by is: the actor's app_user
  // row may be gone while the fact that a reveal happened must survive.
  viewerId: uuid('viewer_id'),
  revealedAt: timestamp('revealed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('contact_access_tenant_contact_idx').on(t.tenantId, t.contactId)])

export const verificationMethodEnum = pgEnum('verification_method', [
  'KNOWN_TO_CURATOR', 'EMAIL_ON_FILE', 'PHONE_ON_FILE', 'IN_PERSON', 'OTHER',
])

// The authority on "is this person under takedown right now". Every guard in
// the feature keys on THIS row and not on membership.linkedPersonId, because
// the cascade hard-deletes the membership row — so a guard keyed there would
// be destroyed by the very operation it exists to guard (spec C3).
//
// Not append-only, unlike revision and contact_access: retracted_at is the
// house soft-delete idiom, and "under takedown NOW" has to be a plain lookup
// rather than the max() an append-only two-row design would force.
//
// verification_method is an enum and not free text on purpose. It replaced an
// `identity_note text not null` that invited the curator to write down how
// they proved it was really them — new, more sensitive identifying data,
// created by the act of forgetting, kept indefinitely, in the clear in every
// nightly dump. The enum is the proof; verification_ref is a pointer to a
// record held elsewhere under its own retention, never a narrative. The
// length check is what keeps that structural rather than advisory.
export const takedown = pgTable('takedown', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
  honouredAt: timestamp('honoured_at', { withTimezone: true }).notNull().defaultNow(),
  recordedBy: uuid('recorded_by').notNull(),
  verificationMethod: verificationMethodEnum('verification_method').notNull(),
  verificationRef: text('verification_ref'),
  // The app_user account linked to this person at the moment the cascade ran,
  // or NULL when they held none — roughly 29 of 32 people in production.
  //
  // It exists because membership.linked_person_id, the ONLY link the schema
  // has between an account and a person, is DESTROYED by the cascade itself:
  // _takedownPerson deletes a non-self target's membership row (takedown.ts).
  // Any guard that asked "which account belongs to this taken-down person?"
  // through membership therefore answered "none" for exactly the case it
  // existed to cover — the masking of app_user.display_name shipped that way
  // and could only ever fire for a self-takedown. This column is the cascade's
  // own record of the fact, written in the same transaction and BEFORE the
  // membership delete, which restores the rule that this row is the authority
  // on takedown state (spec C3).
  //
  // Named for what it holds — the SUBJECT's account — not for an outcome:
  // 'removed_user_id' would be a lie on the skipped-self branch, where the
  // membership survives on purpose and nothing is removed.
  //
  // No foreign key, matching recorded_by/retracted_by on this table and
  // revision.changed_by: the fact that an account was the subject of a
  // takedown must outlive the account row itself.
  //
  // NOT app-updatable. The column grant this table carries
  // (drizzle/0018) is UPDATE (retracted_at, retracted_by) only, so this is
  // write-once-at-insert by database privilege, not by convention.
  subjectUserId: uuid('subject_user_id'),
  // The cascade's revision group. Retraction reads it to find exactly which
  // contacts THIS cascade suppressed, and _undoRevision reads it to refuse an
  // undo of the removal. See repos/person.ts and repos/contacts.ts, whose
  // groupId parameters exist only to make this column meaningful.
  groupId: uuid('group_id').notNull(),
  retractedAt: timestamp('retracted_at', { withTimezone: true }),
  retractedBy: uuid('retracted_by'),
}, (t) => [
  index('takedown_tenant_person_idx').on(t.tenantId, t.personId),
])

// Which contact rows THIS cascade suppressed. Replaces v1's plan to infer them
// from a shared revision group_id — that design made one group span person,
// contact_method and membership, which _undoRevisionGroup (undo.ts:525-529)
// explicitly throws on and which made the Activity row's Undo button
// non-deterministic (R1).
//
// Explicit beats inferred here for a second reason: contact revisions are
// written with redact: true, so their values are NULL. Reconstructing "what did
// we suppress" from a log that deliberately forgets is the wrong direction.
export const takedownContact = pgTable('takedown_contact', {
  takedownId: uuid('takedown_id').notNull().references(() => takedown.id),
  contactId: uuid('contact_id').notNull().references(() => contactMethod.id),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
}, (t) => [
  primaryKey({ columns: [t.takedownId, t.contactId] }),
  // tests/schema.test.ts requires every DOMAIN_TABLES member to carry a
  // tenant_id-leading index. The composite PK above leads on takedown_id, not
  // tenant_id, so it doesn't satisfy that invariant on its own — this does.
  // Not in the brief's Step 1 listing; found by running the full suite.
  index('takedown_contact_tenant_idx').on(t.tenantId),
])

export const revision = pgTable('revision', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  tableName: text('table_name').notNull(),
  recordId: uuid('record_id').notNull(),
  field: text('field').notNull(),
  oldValue: jsonbValue('old_value'),
  newValue: jsonbValue('new_value'),
  redacted: boolean('redacted').notNull().default(false),
  changedBy: uuid('changed_by'),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  reason: text('reason'),
  // Grouped date undo (Task 5 / audit-dataloss #4): a re-parsed date writes
  // five revisions (date_qualifier/date_precision/date_start/date_end/
  // date_text) that must move together. Rows sharing a non-null groupId are
  // one logical edit — undo.ts undoes the whole group atomically instead of
  // one column at a time. Nullable: only date-field revisions ever set it.
  groupId: uuid('group_id'),
}, (t) => [
  index('revision_tenant_record_idx').on(t.tenantId, t.tableName, t.recordId),
  index('revision_group_id_idx').on(t.groupId).where(sql`${t.groupId} is not null`),
])

// Every table RLS applies to. Used by the RLS migration generator and tests.
export const DOMAIN_TABLES = [
  'person', 'person_name', 'family_union', 'child_link', 'place', 'event',
  'source', 'media', 'media_tag', 'story', 'contact_method', 'contact_access',
  'revision', 'takedown', 'takedown_contact', 'recording', 'ingest_suggestion',
] as const

// ---- auth/infrastructure tables (no tenant_id, no RLS — see plan 1a) ----
export const session = pgTable('session', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  ip: text('ip'),
  userAgent: text('user_agent'),
}, (t) => [index('session_user_idx').on(t.userId)])

export const magicLink = pgTable('magic_link', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  purpose: text('purpose').notNull().default('LOGIN'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  requestIp: text('request_ip'),
}, (t) => [index('magic_link_email_idx').on(t.email, t.createdAt)])

// A fact about a USER, not about a tenant — so no tenant_id and no RLS, the
// same reasoning that keeps app_user and session out of DOMAIN_TABLES. A
// person's acceptance of the terms does not belong to whichever family tree
// they happen to join.
//
// Append-only by trigger AND by grant, mirroring revision
// (drizzle/0001_rls.sql:25-34) and contact_access
// (drizzle/0012_contact_access.sql). Both, not either: the trigger stops the
// owner too, and the grant stops app_rw even if someone drops the trigger.
//
// `document` is text + a CHECK rather than a pgEnum. Deliberate: this repo's
// named schema trap is enum ORDER drift (see sexEnum's comment and
// drizzle/0007_gender_values.sql), and a two-value CHECK is cheaper to widen,
// cheaper to read in a dump, and carries none of that risk. The TS union in
// src/lib/consent.ts is the type-level half.
export const consent = pgTable('consent', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  document: text('document').notNull(),
  version: text('version').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
  // Nullable: a request with no X-Forwarded-For keys the limiter on the
  // literal 'noip', but storing that string here would dress an absence up as
  // a datum. Null says "not recorded", which is what happened.
  ip: text('ip'),
}, (t) => [index('consent_user_idx').on(t.userId, t.document)])

// Deliberately outside RLS (not in DOMAIN_TABLES) — acceptance runs before the
// recipient has any session or tenant context, so no row policy could match.
export const invite = pgTable('invite', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  // NULL means an OPEN invite: a link with no address bound to it, accepted by
  // whoever opens it and then signs in. The email path still requires one, and
  // still creates the app_user under it.
  //
  // Nullable rather than a sentinel string because every guard keyed on this
  // column must MISS for an open invite, not match something: the live-invite
  // unique index below, the already-a-member lookup in _sendInvite, and
  // findPendingForEmail all compare on equality, and SQL equality is never
  // true for NULL. A sentinel would have had to be excluded by hand in each.
  email: text('email'),
  tokenHash: text('token_hash').notNull().unique(),
  role: membershipRoleEnum('role').notNull().default('MEMBER'),
  invitedBy: uuid('invited_by').notNull().references(() => appUser.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by').references(() => appUser.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('invite_tenant_email_idx').on(t.tenantId, t.email),
  index('invite_tenant_inviter_idx').on(t.tenantId, t.invitedBy),
  // At most one LIVE invite per (tenant, email). The application guard is
  // check-then-write, so two concurrent sends both passed it — and a second
  // live invite is what let an accept silently no-op while reporting success.
  //
  // Expiry deliberately is NOT in the predicate: an index predicate must be
  // IMMUTABLE and `expires_at > now()` is not. An expired-but-unrevoked row
  // therefore still occupies the slot, which is why _sendInvite retires it
  // before issuing a replacement.
  uniqueIndex('invite_live_email_unique')
    .on(t.tenantId, t.email)
    .where(sql`${t.consumedAt} is null and ${t.revokedAt} is null`),
  // The same "one live invite" rule for OPEN invites, keyed on the person
  // instead. It needs its own index precisely because the one above cannot do
  // it: a unique index treats every NULL as distinct, so unlimited live
  // open invites for one person would satisfy it.
  //
  // Person rather than email is the only key available, and is the right one —
  // an open invite names no address, so "who is this for?" is answered solely
  // by person_id. Without this, two live open links for one relative could be
  // in circulation and the loser would fail at membership_linked_person_unique
  // AFTER the invitee had signed in, which reads as "your account is broken"
  // rather than "that link is stale".
  uniqueIndex('invite_live_open_person_unique')
    .on(t.tenantId, t.personId)
    .where(sql`${t.email} is null and ${t.consumedAt} is null and ${t.revokedAt} is null`),
])

export type Invite = typeof invite.$inferSelect

export const rateLimitHit = pgTable('rate_limit_hit', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  key: text('key').notNull(),
  // Nullable, and that is the honest shape rather than a gap. The limiters
  // that matter most — magic link, password, signup, invite preview — fire
  // BEFORE any tenant is known, and pushing a placeholder tenant id into them
  // would make the one table with an honest shape lie. Set only by callers
  // that already hold a tenant (today: invite:user:*).
  //
  // Added while it is cheap. This is a hot table; an ALTER on it later is not.
  tenantId: uuid('tenant_id'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('rate_limit_key_at_idx').on(t.key, t.at)])
