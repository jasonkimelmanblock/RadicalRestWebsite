ALTER TABLE "registrations" ADD COLUMN "stripe_session_id" text;
ALTER TABLE "registrations" ADD COLUMN "payment_status" text;
ALTER TABLE "registrations" ADD COLUMN "amount_paid" integer;
ALTER TABLE "registrations" ADD COLUMN "paid_at" timestamp;
ALTER TABLE "registrations" ADD COLUMN "source" text DEFAULT 'website' NOT NULL;
CREATE UNIQUE INDEX "registrations_stripe_session_id_idx" ON "registrations" ("stripe_session_id");
ALTER TABLE "registrations" ADD COLUMN "hold_token" text;
