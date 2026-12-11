-- 0009: search by meaning with pgvector (step 8).
--
-- Passages and their embeddings live in the SAME database as the sales data,
-- under the SAME forced row-level security, so search by meaning adds no new
-- way for one company to see another's documents. Run on every tenant
-- database (shared and each dedicated one) with `npm run db:migrate:all`.
--
-- The embeddings model is bge-m3 on Workers AI: 1,024 numbers per text, so
-- every vector column is vector(1024). A vector of any other length is
-- refused by Postgres itself.

CREATE EXTENSION IF NOT EXISTS vector;

-- One row per policy document a company has (discounts, returns, ...).
-- embedding_model records which model embedded its passages. The search only
-- compares a question with passages embedded by the same model, because
-- vectors from two different models don't mean the same thing.
CREATE TABLE public.policy_documents (
  org_id          text NOT NULL CHECK (length(org_id) > 0),
  document_id     text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  title           text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  embedding_model text NOT NULL CHECK (length(embedding_model) > 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule: the passage, the line it sits on in its document (the
-- citation), and its embedding. The company is in every key, including the
-- foreign key, so a passage can never point at another company's document.
CREATE TABLE public.policy_passages (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  line        integer NOT NULL CHECK (line > 0),
  content     text NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 2000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Products get a description and its embedding, for find_products. Both may
-- be NULL: a product with no description is simply not found by meaning.
ALTER TABLE public.products
  ADD COLUMN description text CHECK (description IS NULL OR length(trim(description)) BETWEEN 1 AND 1000),
  ADD COLUMN description_model text,
  ADD COLUMN description_embedding vector(1024);

-- Forced row-level security, exactly as in 0006: USING for what a query may
-- see, WITH CHECK for what it may write, both on the company forTenant()
-- sets for one transaction. FORCE applies it to the table owner too.
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_documents TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_passages TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The search tools only read. Passages are loaded by `npm run embed` as the
-- owner, like the seed scripts, so the connector gets no write grant here.
GRANT SELECT ON public.policy_documents, public.policy_passages TO stockroom_app;

-- Row-level security doesn't cover TRUNCATE, so nobody keeps it (see 0006).
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM PUBLIC, CURRENT_USER;
