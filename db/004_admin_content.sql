CREATE TABLE IF NOT EXISTS admin_vocabulary_word (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit smallint NOT NULL CHECK (unit BETWEEN 1 AND 10),
  word text NOT NULL CHECK (length(trim(word)) BETWEEN 1 AND 120),
  meaning_vi text NOT NULL CHECK (length(trim(meaning_vi)) BETWEEN 1 AND 500),
  ipa text CHECK (length(ipa) <= 120),
  example_en text CHECK (length(example_en) <= 1000),
  created_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_vocabulary_word_active_unique
  ON admin_vocabulary_word(unit, lower(word)) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS admin_vocabulary_unit_idx ON admin_vocabulary_word(unit) WHERE archived_at IS NULL;
CREATE TABLE IF NOT EXISTS admin_quiz_question (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit smallint NOT NULL CHECK (unit BETWEEN 1 AND 10),
  question text NOT NULL CHECK (length(trim(question)) BETWEEN 1 AND 1000),
  answer text NOT NULL CHECK (length(trim(answer)) BETWEEN 1 AND 500),
  options jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options)='array'),
  explanation text NOT NULL DEFAULT '' CHECK (length(explanation) <= 2000),
  created_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_quiz_question_active_unique
  ON admin_quiz_question(unit, lower(question)) WHERE archived_at IS NULL;
