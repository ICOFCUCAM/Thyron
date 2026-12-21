-- THYRON database migration 0012: coverage of a political organisation's own
-- communications (owner instruction, 2026-12-21, extending D-14).
--
-- The add-on lets a political organisation monitor coverage of its own
-- communications, as well as mentions of its own name. A new term type,
-- own_publication, names one of the organisation's own published content
-- items (a press release, statement, announcement...). It must point at that
-- item, which must belong to the same tenant and workspace and be published:
-- coverage of anyone else's material cannot be tracked through it. All the
-- D-14 limits still hold: platform approval, add-on charge, approved terms
-- only, approval by a second person, never targeting individuals.
SET ROLE thyron_owner;

UPDATE global.service_modules
   SET name = 'Own Communications and Mention Monitoring (political organisations)'
 WHERE code = 'own_mention_monitoring';

ALTER TABLE intelligence.own_mention_terms
  ADD COLUMN source_asset_id uuid,
  DROP CONSTRAINT own_mention_terms_term_type_check,
  ADD CONSTRAINT own_mention_terms_term_type_check CHECK (term_type IN (
    'organisation_name', 'candidate_name', 'official_account', 'slogan', 'campaign_name', 'own_publication')),
  ADD CONSTRAINT own_publication_names_its_asset CHECK ((term_type = 'own_publication') = (source_asset_id IS NOT NULL)),
  ADD CONSTRAINT own_mention_terms_asset_fk FOREIGN KEY (source_asset_id, tenant_id) REFERENCES content.assets(id, tenant_id);

-- The item must be the organisation's own, in the same workspace, and
-- published (or withdrawn later: coverage of a withdrawn item may still be
-- tracked). Checked when the term is added and again when it is approved.
CREATE OR REPLACE FUNCTION intelligence.check_own_publication_term() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.term_type <> 'own_publication' OR NEW.source_asset_id IS NULL THEN  -- the CHECK constraint refuses a missing item
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM content.assets a
                  WHERE a.id = NEW.source_asset_id AND a.tenant_id = NEW.tenant_id
                    AND a.workspace_id = NEW.workspace_id AND a.status IN ('published', 'withdrawn')) THEN
    RAISE EXCEPTION 'an own-publication term must name a published item of this organisation''s workspace'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER own_mention_terms_publication BEFORE INSERT OR UPDATE ON intelligence.own_mention_terms
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_own_publication_term();

COMMENT ON COLUMN intelligence.own_mention_terms.source_asset_id IS
  'For own_publication terms: the organisation''s own published content item whose coverage is monitored';

RESET ROLE;
