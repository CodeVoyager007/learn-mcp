-- 0012: remember which draft an order came from (step 11).
--
-- submit_draft passes the id of the user's draft (kept in their UserState
-- Durable Object) with the order. If the order is saved but the draft isn't
-- cleared (say the connection drops in between) and the user submits again,
-- the server finds the order already saved for that draft and returns it,
-- instead of creating a second one. Orders made by create_order directly
-- have no draft, so the column stays NULL for them.
--
-- The unique index is the last line of defence: even two submits racing
-- each other can't both save an order for the same draft in one company.

ALTER TABLE public.orders ADD COLUMN draft_id uuid;

CREATE UNIQUE INDEX orders_one_per_draft ON public.orders (org_id, draft_id) WHERE draft_id IS NOT NULL;
