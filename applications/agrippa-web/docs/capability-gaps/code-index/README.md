# Incremental code and symbol indexing

**Current state.** New hosted Codex chats can search across approved GitHub repositories by file path and declared symbol. The tool gives each result a commit-specific link and a line number for a symbol. A Jira-linked agent can use the issue’s requirements to find and open the relevant repositories.

The gateway checks GitHub at startup and every five minutes by default. It indexes the bundled commit of the primary worker repository and the default branch of each additional approved repo. It reuses symbols for unchanged Git blobs, parses changed files and removes deleted paths when the new snapshot is published. Git snapshots are checked against the repository grants before a query runs. If a refresh fails after a successful access check, the previous index is marked stale. Explicit permission denial suppresses results. The gateway records which repositories a chat used so access checks apply to replay as well.

File search includes tracked files except symlinks, submodules and common installed dependency directories. Tree-sitter extracts symbols from JavaScript, TypeScript, Python, Go, Rust, Java, C, C++ and C#. Individual files over 192 KiB remain searchable by path. Each repo is limited to 30,000 files and 24 MiB of index data. Index snapshots live in the gateway’s persistent data directory. The Git cache lives on the gateway task’s temporary filesystem.

## ISE implementation

Repository CI puts a zip in the code-uploads S3 bucket using a GitHub Actions role. An EventBridge rule on zip uploads runs `applications/code_indexer/lambda_function.py` with `detail.bucket.name` and `detail.object.key`. The basename without `.zip` gives the repo name. The worker filters supported paths, indexes chunks of up to about 2,000 characters with Bedrock embeddings, and extracts file-level symbols into a separate index. Chunk records include `repo_name`, `file_path`, `chunk_id`, `language`, `content` and `embedding`. Symbol records include extracted symbols and file content. Large files can be excluded from chunking with truncated file content retained for symbol lookup.

The indexes are `{collection}-code` and `{collection}-symbols`. The OpenSearch Serverless client signs AWS requests and uses a vector field sized to the embedding model. ISE removes the repo's previous chunks and symbols before reindexing. The code index also feeds Jira ticket enrichment, chat retrieval, log-group discovery and the repo picker. The S3 zip lifetime and GitHub org membership do not determine picker contents.

## Further capabilities

Optional hybrid semantic search uses Titan Text Embeddings V2 for up to 1,200 source files per repository and reuses vectors for unchanged Git blobs. Revision and permission checks also apply to semantic results. Push-triggered ingestion, additional branch indexes, and an indexed repository picker remain separate capabilities. CodeSense remains available for questions against its own configured index.

## Acceptance

The local Git fixture verifies file and symbol search over two revisions, unchanged-file reuse, deletions, failure recovery and GitHub permission denial. The hosted fixture verifies that Codex starts from a Jira ticket without a repository name, opens the authorized match and cites the exact commit. It also checks that a user cannot discover a private repository or replay a chat after a repository grant is removed. [AWS setup and smoke test](../../../../../infrastructure/README.md#incremental-code-search)

ISE references: `infrastructure/app_stacks/indexer_stack.py`, `infrastructure/app_stacks/opensearch_stack.py`, `applications/code_indexer/lambda_function.py`, `applications/code_indexer/zip_processor.py`, `applications/code_indexer/symbol_extractor.py`, `applications/shared/opensearch_client.py`.
