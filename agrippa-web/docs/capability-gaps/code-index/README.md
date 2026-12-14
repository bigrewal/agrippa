# OpenSearch code and symbol indexing

**Gap.** Ask mode reads files from one Git revision. ISE-agrippa has a shared repository catalog and searchable semantic chunks and code symbols across indexed repos. CodeSense maintains its own index and answers repository questions through a separate API.

## ISE implementation

Repository CI puts a zip in the code-uploads S3 bucket using a GitHub Actions role. An EventBridge rule on zip uploads runs `applications/code_indexer/lambda_function.py` with `detail.bucket.name` and `detail.object.key`. The basename without `.zip` gives the repo name. The worker filters supported paths, indexes chunks of up to about 2,000 characters with Bedrock embeddings, and extracts file-level symbols into a separate index. Chunk records include `repo_name`, `file_path`, `chunk_id`, `language`, `content` and `embedding`. Symbol records include extracted symbols and file content. Large files can be excluded from chunking with truncated file content retained for symbol lookup.

The indexes are `{collection}-code` and `{collection}-symbols`. The OpenSearch Serverless client signs AWS requests and uses a vector field sized to the embedding model. ISE removes the repo's previous chunks and symbols before reindexing. The code index also feeds Jira ticket enrichment, chat retrieval, log-group discovery and the repo picker. The S3 zip lifetime and GitHub org membership do not determine picker contents.

## Build in agrippa-web

1. Set up the S3 upload bucket, caller trust for approved repository CI and EventBridge delivery. Deploy the existing Python indexer or a worker with the same event contract. Restrict uploads by repo/namespace and validate the archive and expanded file limits. Record owner, repo, source commit, event ID and indexing status at ingestion.
2. Configure `AWS_REGION`, `OPENSEARCH_ENDPOINT`, `OPENSEARCH_COLLECTION_NAME` and a matching `EMBEDDING_MODEL_ID` for ingest and query. ISE defaults to `amazon.titan-embed-text-v1` and a 1,536-dimensional code vector field. Provision the embedding model's invoke permission on both paths. Authorize the worker to write the two indexes and the gateway to read them. Include the Serverless data access policy and network access as well as IAM. For a fresh implementation, stage a new revision before switching queries from the old revision, so a failed or out-of-order upload cannot erase the last good index.
3. Implement a `searchCode({query,repos,limit})` adapter that embeds the query once and filters to authorized repos and live revisions. Add lexical or symbol lookup for exact filenames and names. Return `{repo,commit,path,chunkId,excerpt,url}` and line ranges if indexed. Build GitHub citations from the pinned commit. Keep the current snapshot tools for exact file reads in the local workspace.
4. Add a repo catalog endpoint sourced from the index or successful ingestion records. Use it for the [GitHub picker](../github/README.md). Register code search as a bounded dynamic tool or a [Legere source](../legere-chat/README.md). Return a distinct unavailable result when the index cannot be reached.

## Acceptance

Index a tiny repo containing known symbols and two consecutive versions of a file. Check exact and semantic search, revision-correct citations, removal of stale results, duplicate delivery and preservation of the previous revision after a failed reindex. Verify another user cannot discover or search a repo outside their authorized catalog.

ISE references: `infrastructure/app_stacks/indexer_stack.py`, `infrastructure/app_stacks/opensearch_stack.py`, `applications/code_indexer/lambda_function.py`, `applications/code_indexer/zip_processor.py`, `applications/code_indexer/symbol_extractor.py`, `applications/shared/opensearch_client.py`.
