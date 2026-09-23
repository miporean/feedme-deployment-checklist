-- Add "ask for Google review" tick to the Remark & Photo step
ALTER TABLE deployments ADD COLUMN check_google_review INTEGER DEFAULT 0;
