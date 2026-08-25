-- RLS on every domain table: policy keys on transaction-local app.tenant_id.
-- FORCE applies it to the table owner too; superuser (backups) still bypasses.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'person','person_name','family_union','child_link','place','event',
    'source','media','media_tag','story','contact_method','revision'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- NULLIF guards against a pooled connection whose transaction-local
    -- app.tenant_id was set and then released: current_setting(..., true)
    -- then returns '' (not NULL) on that connection, and ''::uuid errors
    -- instead of comparing false. NULLIF coerces '' to NULL first so the
    -- comparison is NULL (policy denies) rather than a cast exception.
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- revision is append-only for everyone, including the owner.
CREATE OR REPLACE FUNCTION forbid_revision_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'revision table is append-only';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER revision_no_update BEFORE UPDATE OR DELETE ON revision
  FOR EACH ROW EXECUTE FUNCTION forbid_revision_mutation();

-- app_rw gets no UPDATE on revision either (INSERT/SELECT only).
REVOKE UPDATE ON revision FROM app_rw;
