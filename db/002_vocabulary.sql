CREATE TABLE IF NOT EXISTS vocabulary_word (
  id text PRIMARY KEY,
  unit smallint NOT NULL CHECK (unit BETWEEN 1 AND 10),
  position smallint NOT NULL CHECK (position > 0),
  word text NOT NULL,
  meaning_vi text NOT NULL,
  ipa text,
  example_en text,
  source_version text NOT NULL CHECK (source_version = 'v2-original'),
  UNIQUE(unit, position),
  UNIQUE(unit, word)
);
CREATE INDEX IF NOT EXISTS vocabulary_unit_word_idx ON vocabulary_word(unit, position);
CREATE OR REPLACE FUNCTION reject_legacy_vocabulary_change() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Legacy vocabulary is immutable; add corrections as a separately reviewed content version.'; END; $$;
DROP TRIGGER IF EXISTS legacy_vocabulary_immutable ON vocabulary_word;
CREATE TRIGGER legacy_vocabulary_immutable BEFORE UPDATE OR DELETE ON vocabulary_word
FOR EACH ROW EXECUTE FUNCTION reject_legacy_vocabulary_change();
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON vocabulary_word FROM PUBLIC;
