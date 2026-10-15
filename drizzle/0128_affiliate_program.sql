CREATE TABLE IF NOT EXISTS "affiliate_commissions" (
	"id" text PRIMARY KEY NOT NULL,
	"affiliate_id" text NOT NULL,
	"referral_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"stripe_invoice_id" text NOT NULL,
	"kind" text DEFAULT 'commission' NOT NULL,
	"refunded_through_cents" integer DEFAULT 0 NOT NULL,
	"base_cents" integer NOT NULL,
	"amount_cents" integer NOT NULL,
	"commission_percent" integer NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"payout_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "affiliate_payouts" (
	"id" text PRIMARY KEY NOT NULL,
	"affiliate_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"method" text,
	"stripe_transfer_id" text,
	"note" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "affiliate_referrals" (
	"id" text PRIMARY KEY NOT NULL,
	"affiliate_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"referred_user_id" text,
	"first_paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "affiliates" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"code" text NOT NULL,
	"commission_percent" integer DEFAULT 25 NOT NULL,
	"commission_months" integer DEFAULT 12 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"user_id" text,
	"click_count" integer DEFAULT 0 NOT NULL,
	"stripe_account_id" text,
	"stripe_payouts_ready" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "affiliates_email_unique" UNIQUE("email"),
	CONSTRAINT "affiliates_code_unique" UNIQUE("code"),
	CONSTRAINT "affiliates_stripe_account_id_unique" UNIQUE("stripe_account_id")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_commissions_affiliate_id_affiliates_id_fk'
  ) THEN
    ALTER TABLE "affiliate_commissions"
      ADD CONSTRAINT "affiliate_commissions_affiliate_id_affiliates_id_fk"
      FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliates"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_commissions_referral_id_affiliate_referrals_id_fk'
  ) THEN
    ALTER TABLE "affiliate_commissions"
      ADD CONSTRAINT "affiliate_commissions_referral_id_affiliate_referrals_id_fk"
      FOREIGN KEY ("referral_id") REFERENCES "public"."affiliate_referrals"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_commissions_payout_id_affiliate_payouts_id_fk'
  ) THEN
    ALTER TABLE "affiliate_commissions"
      ADD CONSTRAINT "affiliate_commissions_payout_id_affiliate_payouts_id_fk"
      FOREIGN KEY ("payout_id") REFERENCES "public"."affiliate_payouts"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_payouts_affiliate_id_affiliates_id_fk'
  ) THEN
    ALTER TABLE "affiliate_payouts"
      ADD CONSTRAINT "affiliate_payouts_affiliate_id_affiliates_id_fk"
      FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliates"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_referrals_affiliate_id_affiliates_id_fk'
  ) THEN
    ALTER TABLE "affiliate_referrals"
      ADD CONSTRAINT "affiliate_referrals_affiliate_id_affiliates_id_fk"
      FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliates"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_referrals_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "affiliate_referrals"
      ADD CONSTRAINT "affiliate_referrals_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliate_referrals_referred_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "affiliate_referrals"
      ADD CONSTRAINT "affiliate_referrals_referred_user_id_user_id_fk"
      FOREIGN KEY ("referred_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'affiliates_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "affiliates"
      ADD CONSTRAINT "affiliates_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "affiliate_commissions_invoice_kind_uidx" ON "affiliate_commissions" USING btree ("stripe_invoice_id","kind","refunded_through_cents");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "affiliate_commissions_affiliate_idx" ON "affiliate_commissions" USING btree ("affiliate_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "affiliate_commissions_payout_idx" ON "affiliate_commissions" USING btree ("payout_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "affiliate_payouts_affiliate_idx" ON "affiliate_payouts" USING btree ("affiliate_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "affiliate_payouts_status_idx" ON "affiliate_payouts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "affiliate_referrals_org_uidx" ON "affiliate_referrals" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "affiliate_referrals_affiliate_idx" ON "affiliate_referrals" USING btree ("affiliate_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "affiliates_user_idx" ON "affiliates" USING btree ("user_id");