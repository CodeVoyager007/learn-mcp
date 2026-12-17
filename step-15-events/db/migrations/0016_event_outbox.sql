-- 0016: the event outbox (step 15).
--
-- An event is written here IN THE SAME TRANSACTION as the change that caused
-- it (the transactional outbox pattern): an order that commits always has
-- its order.created row, and an order that rolls back never does. A queue
-- consumer publishes the rows to webhook subscribers afterwards, so a slow
-- subscriber never holds up create_order, and a failed send after the commit
-- never loses an event. Poll clients and list_recent_events read this table
-- directly.
--
-- - position orders the company's events and is the cursor clients resume from.
-- - event_id is the stable id a client uses to ignore a copy.
-- - dedupe_key makes "send once" a database rule: sales.threshold_reached is
--   keyed by month, so crossing the threshold is recorded once per month,
--   however many orders follow.
-- - payloads are small: ids, totals and a customer name, never an email,
--   phone number or address.

CREATE TABLE public.event_outbox (
  org_id       text        NOT NULL CHECK (length(org_id) > 0),
  position          bigint      GENERATED ALWAYS AS IDENTITY,
  event_id     uuid        NOT NULL DEFAULT gen_random_uuid(),
  name         text        NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key   text        NOT NULL,
  payload      jsonb       NOT NULL,
  happened_at  timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, position),
  CONSTRAINT event_outbox_one_id UNIQUE (org_id, event_id),
  UNIQUE (org_id, name, dedupe_key)
);

CREATE INDEX event_outbox_unpublished ON public.event_outbox (org_id, position) WHERE published_at IS NULL;

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.event_outbox TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Insert with the order, read for polling, mark published. No DELETE.
GRANT SELECT, INSERT, UPDATE ON public.event_outbox TO stockroom_app;
REVOKE TRUNCATE ON public.event_outbox FROM PUBLIC, CURRENT_USER;
