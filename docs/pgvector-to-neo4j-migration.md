# pgvector to Context Graph Vector Migration

## Completed

- **Feedback semantic search**: Now uses the context graph `feedback_embedding` vector index instead of pgvector.
- **Meeting-service schema**: Embedding dimension aligned to 1536 (was 768).

## Staged Cleanup (future)

Postgres embedding columns are kept temporarily for rollback. When confident:

1. **feedback_items.embedding** – Drop after backfill validated and graph search is stable.
2. **product_insights.embedding** – Not used for semantic search; drop if semantic search not planned.
3. **meeting_summaries.embedding** – ✅ Dropped (migration 0011). Meeting embeddings stored in the context graph only.

## pgvector extension

Keep `CREATE EXTENSION IF NOT EXISTS vector` and `pgvector/pgvector:pg16` until all embedding columns are dropped. No runtime vector queries remain; columns are write-only or dormant.
