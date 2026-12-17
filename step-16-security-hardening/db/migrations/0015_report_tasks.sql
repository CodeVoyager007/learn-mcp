-- 0015: sales reports as MCP tasks (step 14).
--
-- - A report can now cover a period of whole years, not just one: the
--   Workflow reads orders from period_start up to (not including)
--   period_end. report_year stays as the first year, for display.
-- - Two new states: awaiting_confirmation (a report longer than a year waits
--   for the user to confirm its size, the task's input_required state) and
--   cancelled (the user cancelled the task, or it couldn't continue).
-- - question holds the confirmation text the task shows while it waits.

ALTER TABLE public.sales_reports
  ADD COLUMN period_start date,
  ADD COLUMN period_end   date,
  ADD COLUMN question     text CHECK (length(question) <= 500),
  ADD CONSTRAINT sales_reports_period_order CHECK (period_end > period_start);

ALTER TABLE public.sales_reports DROP CONSTRAINT sales_reports_status_check;
ALTER TABLE public.sales_reports ADD CONSTRAINT sales_reports_status_check
  CHECK (status IN ('queued', 'running', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));
