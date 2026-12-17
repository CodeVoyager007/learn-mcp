-- 0018: plans, each company's plan, Stripe Checkout sessions and the Stripe
-- events already handled (step 20).
--
-- Billing lives in the SHARED database for every company, next to the
-- tenants registry, so an enterprise company's plan is kept in the same
-- place as everyone else's. Every database runs the same numbered
-- migrations, so a dedicated database has these tables too, empty and never
-- read.
--
-- What stays out of here: card numbers and anything else about payment.
-- Payment happens on Stripe's own pages. We keep only Stripe's ids.

-- The three plans. A price list, not company data: everyone may read it.
CREATE TABLE public.billing_plans (
  plan_id         text    PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  title           text    NOT NULL,
  -- Higher is bigger. Queued work started on a plan stops if the company's
  -- plan later ranks lower (a cancellation or downgrade).
  plan_rank       integer NOT NULL UNIQUE CHECK (plan_rank >= 0),
  -- Usage units per calendar month (UTC). One tool call is one unit; reports
  -- and imports cost more (src/plans.ts).
  monthly_units   integer NOT NULL CHECK (monthly_units > 0),
  price_usd_cents integer NOT NULL CHECK (price_usd_cents >= 0),
  summary         text    NOT NULL
);

INSERT INTO public.billing_plans (plan_id, title, plan_rank, monthly_units, price_usd_cents, summary) VALUES
  ('free', 'Free', 0, 300, 0, 'For trying Stockroom: 300 units a month.'),
  ('pro', 'Pro', 1, 5000, 1900, 'For one busy shop: 5,000 units a month.'),
  ('team', 'Team', 2, 25000, 7900, 'For a sales team: 25,000 units a month.');

ALTER TABLE public.billing_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY price_list ON public.billing_plans FOR SELECT TO stockroom_app USING (true);
GRANT SELECT ON public.billing_plans TO stockroom_app;

-- One row per company that has ever had a paid plan. No row means Free.
CREATE TABLE public.company_billing (
  org_id                 text        PRIMARY KEY CHECK (length(org_id) > 0),
  plan_id                text        NOT NULL DEFAULT 'free' REFERENCES public.billing_plans (plan_id),
  status                 text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled')),
  stripe_customer_id     text        CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  stripe_subscription_id text        UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  current_period_end     timestamptz,
  -- The `created` time (Unix seconds) of the newest Stripe event applied. An
  -- event older than this is recorded but changes nothing, so a late event
  -- can't undo a newer change.
  applied_event_created  bigint      NOT NULL DEFAULT 0,
  plan_changes           integer     NOT NULL DEFAULT 0,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_billing FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_billing TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON public.company_billing TO stockroom_app;

-- Every Checkout session the server created, recorded against the company
-- that asked for it. The webhook finds the company HERE, never from Stripe
-- metadata or anything a client sent.
CREATE TABLE public.checkout_sessions (
  session_id             text        PRIMARY KEY CHECK (session_id ~ '^cs_(test|live)_[A-Za-z0-9]+$'),
  org_id                 text        NOT NULL CHECK (length(org_id) > 0),
  plan_id                text        NOT NULL REFERENCES public.billing_plans (plan_id) CHECK (plan_id <> 'free'),
  started_by             text        NOT NULL,
  stripe_subscription_id text        UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  created_at             timestamptz NOT NULL DEFAULT now(),
  completed_at           timestamptz
);
CREATE INDEX checkout_sessions_org ON public.checkout_sessions (org_id, created_at DESC);

ALTER TABLE public.checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.checkout_sessions TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
-- The one narrow lookup the webhook needs. A Stripe webhook arrives with no
-- signed-in user, so no company is set and the policy above hides every
-- row. After verifying Stripe's signature, the webhook sets
-- app.billing_lookup to the session id (or subscription id) from the signed
-- event, in a read-only transaction, and reads org_id. This policy lets that
-- one row through and nothing else; it allows no insert or update.
CREATE POLICY webhook_lookup ON public.checkout_sessions FOR SELECT TO stockroom_app
  USING (
    coalesce(current_setting('app.tenant_id', true), '') = ''
    AND length(current_setting('app.billing_lookup', true)) > 3
    AND (session_id = current_setting('app.billing_lookup', true)
         OR stripe_subscription_id = current_setting('app.billing_lookup', true))
  );
GRANT SELECT, INSERT, UPDATE ON public.checkout_sessions TO stockroom_app;

-- Each Stripe event handled once: a repeat delivery finds its id here.
CREATE TABLE public.stripe_events (
  event_id      text        PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]+$'),
  org_id        text        NOT NULL CHECK (length(org_id) > 0),
  event_type    text        NOT NULL,
  event_created bigint      NOT NULL,
  outcome       text        NOT NULL CHECK (outcome IN ('applied', 'older_than_applied', 'ignored')),
  received_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.stripe_events TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
-- UPDATE of the outcome column only: the event is claimed first, then its
-- outcome is recorded in the same transaction.
GRANT SELECT, INSERT, UPDATE (outcome) ON public.stripe_events TO stockroom_app;

REVOKE TRUNCATE ON public.billing_plans, public.company_billing, public.checkout_sessions, public.stripe_events FROM PUBLIC, CURRENT_USER;

-- The audit log (step 16) gets one more outcome: a call refused because the
-- company used up its monthly units.
ALTER TABLE public.tool_audit DROP CONSTRAINT tool_audit_outcome_check;
ALTER TABLE public.tool_audit ADD CONSTRAINT tool_audit_outcome_check
  CHECK (outcome IN ('ok', 'error', 'needs_approval', 'rate_limited', 'failed', 'over_limit'));
