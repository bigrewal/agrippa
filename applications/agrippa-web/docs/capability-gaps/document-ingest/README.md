# Legere document upload and retrieval

**Current state.** Hosted Knowledge can upload PDF, DOCX, PPTX, Markdown and text files. Documents, text and supported embedded PNG/JPEG figures persist on encrypted EFS. Owners can issue time-limited invitations, and revocation applies to search, citations and saved chats. Codex receives authorized text and image evidence. Bedrock embeddings are optional. [AWS configuration](../../../../../infrastructure/README.md#documents)

## ISE implementation

`POST /legere/documents/upload` accepts PDF, DOCX, PPTX, TXT or Markdown and public/private visibility. It creates metadata and returns `{doc_id,upload_url,s3_key}` for a direct S3 upload. The processor extracts text and figures, chunks sections, makes Bedrock embeddings and writes document chunks and section maps to OpenSearch. It saves image objects under the document's S3 prefix. The API lists and returns documents visible to the caller. Only the uploader may edit, reprocess or delete. `GET /legere/documents/{id}/images/{name}` resolves a permitted figure to a short-lived URL. Older rows without visibility are public in ISE.

ISE treats a same-uploader, exact-filename upload as a replacement. It removes the older document only after the new one is indexed, using a cascade across chunk index, section-map index, S3 prefix and metadata. A failed upload leaves the old document accessible. The processor handles overlapping replacement attempts by comparing versions.

## Higher-throughput ingestion design

1. Add upload authorization, file-type and size validation, a document ID, and metadata such as `{id,owner,visibility,filename,status,s3Key,createdAt}`. Restrict each presigned upload to the single object and short expiry. Return progress via a document status endpoint. In a shared deployment, include owner and visibility even when using a fixture store initially.
2. Reuse the ISE Python document parsers and indexer, or implement their extract → section/chunk → embed → index sequence in a queued worker. Include doc ID, uploader, visibility, title, section, location and image references on retrievable records. Write `indexed` only after all required index writes succeed. Reprocess with a fresh revision and make duplicate queue delivery safe.
3. Build a documents management view in `src/app/router.tsx` and typed API client. Enforce the same access policy in the list, detail, exact read, section-map, figure and search paths. Owner-only mutation is separate from visibility. Before replacing or deleting metadata, complete the index and object cascade or retain a recoverable deletion record.
4. Return results to [Legere chat](../legere-chat/README.md) as citations with section/page locators. Save the exact document revision in each citation. If an old revision was removed, show that the figure or document is unavailable without substituting content from a newer revision.

## Acceptance

Upload one PDF with a figure and one Markdown file. Verify status and citations, reprocess, and confirm a second user can access a public doc but cannot find a private doc through search, ID or figure URL. Fail a replacement mid-ingestion and verify the previous indexed version remains available. Delete a test document and check both indexes and object storage.

ISE references: `applications/legere_api/lambda_function.py`, `applications/legere_processor/lambda_function.py`, `applications/legere_processor/document_parser.py`, `applications/legere_processor/document_chunker.py`, `applications/shared/legere_documents.py`, `infrastructure/app_stacks/legere_stack.py`.
