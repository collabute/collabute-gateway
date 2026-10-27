# Manual Vector Index Creation

IVFFlat indexes require ~60MB `maintenance_work_mem` during creation. Managed Postgres defaults (often 16MB) are insufficient, so these indexes are not created by migrations.

## When to Add

Add the index when:

- The table has meaningful data (1000+ rows for feedback_items)
- Semantic search performance matters
- Your Postgres plan allows higher `maintenance_work_mem` (or run via a SQL console session with increased limits)

## Run Manually

Connect to your database (Neon SQL editor or `psql`) and run:

```sql
-- feedback_items
SET maintenance_work_mem = '64MB';
CREATE INDEX IF NOT EXISTS "feedback_items_embedding_idx" ON "feedback_items"
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
```

If `SET maintenance_work_mem` fails (plan limit), try `lists = 16` for lower memory—or run during off-peak when more memory may be available.

**Note:** Meeting embeddings are stored in the context graph only; Postgres `meeting_summaries` no longer has an embedding column.

## Without the Index

Vector search works without the index via sequential scan. Acceptable for small tables (<10k rows).
