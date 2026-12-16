-- 0010: HNSW indexes for search by meaning (step 8, prompt 8).
--
-- At today's size (16 passages and 12 products per company) Postgres reads
-- the whole table faster than it walks an index, and EXPLAIN shows a
-- sequential scan either way (see NOTES.md). The index starts to matter at
-- tens of thousands of passages in one database, where comparing the
-- question with every vector becomes the slow part.
--
-- HNSW is approximate: it finds near neighbours fast, but can miss one.
-- vector_cosine_ops matches the <=> (cosine distance) operator the search
-- uses; an index built for another operator would never be used.
--
-- One caveat for a shared table: the index finds the nearest vectors of ALL
-- companies first, and the company filter (and row-level security) is
-- applied after. With many companies, raise hnsw.ef_search or filter first,
-- or a small company can get fewer than three results. The question set
-- would show it.

CREATE INDEX policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX products_description_embedding_hnsw
  ON public.products USING hnsw (description_embedding vector_cosine_ops);
