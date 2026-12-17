-- 0017: who called which tool, when, and how it ended (step 16).
--
-- One row per tool call. It records the company, the user, the tool, the
-- outcome and how long it took. It never records the arguments or the
-- result, so no customer data, typed confirmation or token ends up here.
-- Rows are append-only for the connector role: no UPDATE or DELETE grant,
-- so a tool bug can't rewrite history. Admins read it with list_audit_log.

CREATE TABLE public.tool_audit (
  org_id      text        NOT NULL CHECK (length(org_id) > 0),
  entry       bigint      GENERATED ALWAYS AS IDENTITY,
  user_id     text        NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  tool        text        NOT NULL CHECK (tool ~ '^[a-z_]{1,64}$'),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'error', 'needs_approval', 'rate_limited', 'failed')),
  duration_ms integer     NOT NULL CHECK (duration_ms >= 0),
  request_id  text,
  called_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, entry)
);

CREATE INDEX tool_audit_recent ON public.tool_audit (org_id, called_at DESC);

ALTER TABLE public.tool_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tool_audit TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON public.tool_audit TO stockroom_app;
REVOKE TRUNCATE ON public.tool_audit FROM PUBLIC, CURRENT_USER;
