BEGIN;

ALTER TABLE app_user
  ADD COLUMN IF NOT EXISTS birth_date date,
  ADD COLUMN IF NOT EXISTS school_name text,
  ADD COLUMN IF NOT EXISTS grade_level text,
  ADD COLUMN IF NOT EXISTS guardian_email text,
  ADD COLUMN IF NOT EXISTS teacher_subject text,
  ADD COLUMN IF NOT EXISTS requested_role text NOT NULL DEFAULT 'STUDENT',
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'VERIFIED',
  ADD COLUMN IF NOT EXISTS verification_method text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='app_user_requested_role_check') THEN
    ALTER TABLE app_user ADD CONSTRAINT app_user_requested_role_check
      CHECK (requested_role IN ('STUDENT','TEACHER'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='app_user_verification_status_check') THEN
    ALTER TABLE app_user ADD CONSTRAINT app_user_verification_status_check
      CHECK (verification_status IN ('VERIFIED','PENDING_GUARDIAN','PENDING_ADMIN','REJECTED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS app_user_verification_idx
  ON app_user(verification_status, created_at DESC);

CREATE TABLE IF NOT EXISTS teacher_invitation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash bytea NOT NULL UNIQUE,
  created_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  redeemed_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  redeemed_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS teacher_invitation_active_idx
  ON teacher_invitation(expires_at) WHERE redeemed_at IS NULL AND revoked_at IS NULL;

COMMIT;
