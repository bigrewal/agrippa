Agrippa Platform: End-to-End Overview
Agrippa is an AI-powered software engineering assistant platform built on AWS. It helps engineering teams manage tickets, generate code, analyze requirements, plan sprints, and interact with tools like Jira, Confluence, and Jama — all with human approval gates to prevent unreviewed AI writes. Here is how it fits together.

1. Entry Points: How Users Interact
Users can reach Agrippa through three surfaces:

React Web UI (applications/ui/) — A full-featured single-page application hosted on CloudFront/S3, authenticated via AWS Cognito OAuth2. It provides ticket management, chat, sprint planning, document management, model administration, and more.
Microsoft Teams Bot (applications/teams_bot/) — Users mention @agrippa in Teams. The bot receives messages via a webhook Lambda, validates JWT tokens, enqueues them to an SQS FIFO queue, and a worker Lambda processes them asynchronously.
API Gateway — All backend services are exposed as Cognito-authorized REST APIs, consumed by both the UI and the Teams bot.
2. Ticket Lifecycle: From Idea to Pull Request
This is the core workflow:

Step 1 — Ticket Creation
A user submits a ticket (story, bug, or task) via the UI (TicketForm) or Teams bot. The tickets-api Lambda (applications/tickets_api/lambda_function.py) stores it in DynamoDB and enqueues it for async enrichment via SQS.

Step 2 — AI Enrichment
The BedrockEnricher (applications/tickets_api/bedrock_enricher.py) uses AWS Bedrock (Claude) to generate a detailed ticket description. It first searches OpenSearch for relevant code context using semantic embeddings (Bedrock Titan), then passes that context to Claude to produce structured markdown content using templates (applications/tickets_api/templates.py).

Step 3 — Human Review
The enriched ticket appears in the UI (TicketDetail). An admin can review, edit, approve, or reject it. Status transitions are enforced by a state machine in TicketsStore.

Step 4 — AI Agent Execution
When approved, an ECS Fargate container runs the AI agent (applications/ai_agent/main.py). The agent operates in one of several personas (modes):

SCOPE — Read-only analysis: explores the codebase, queries logs, searches OpenSearch.
IMPLEMENT — Writes code, runs tests, commits, and opens a pull request.
CODER — Delegates code generation to Aider (an AI coding tool) rather than the internal loop.
GREENFIELD — Creates a brand-new GitHub repository from a template.
EXPLORE — Answers questions via code search and file reading without modifying anything.
Step 5 — The ReAct Loop
The agent runs a ReAct (Reason + Act) loop (applications/ai_agent/core/react_loop_v2.py). In each iteration it:

Calls an LLM (via BedrockWithFallback) to reason about the task.
The LLM selects a tool to call (e.g., read_file, grep, run_tests, commit_and_pr).
The tool executes and returns a result.
The result is fed back to the LLM for the next iteration.
This continues until the agent calls complete or hits the iteration cap (500).
Step 6 — Pull Request & Notification
On success, the agent creates a GitHub PR. The notifier Lambda (applications/teams_bot/notifier.py) watches DynamoDB streams and posts the result back into the Teams thread.

3. Document-Aware RAG Chat (AgrippaLegere)
The Legere feature lets users chat with an AI that has access to uploaded documents, code, Confluence, Jira, and Jama.

Document Upload — Users upload PDFs, DOCX, PPTX, etc. via the UI. The legere-processor Lambda (applications/legere_processor/lambda_function.py) parses them, chunks them semantically, generates Titan embeddings, and stores them in OpenSearch.
Chat — The user sends a message. The ChatEngine (applications/shared/chat_engine.py) classifies the query, fans out searches across OpenSearch (documents + code), Confluence, Jira, and Jama, assembles context, and streams a Claude response back via Server-Sent Events (SSE).
Deep Think ("Dig Deeper") — For complex questions, the UI can launch a full ECS-based EXPLORE agent session. The agent iterates over tools (code search, file reading, Jira queries) and streams progress back to the UI via DynamoDB polling.
4. Human Approval Gate for All Writes
A critical safety principle: no AI can write to an external system without human approval.

Any AI-proposed write (e.g., updating a Jama requirement field, adding a Jira comment) is stored as a ChangeProposal in DynamoDB (applications/shared/change_proposals.py).
The change-api Lambda (applications/change_api/lambda_function.py) exposes approve/reject endpoints.
The UI's ChangeReview component shows the diff and requires a human to click Approve before the write executes.
Only after approval does get_executor dispatch the actual API call to Jama or Jira.
5. Sprint Planning
The Plan feature optimizes sprint schedules using constraint programming:

Users search for Jira tickets via natural language (translated to JQL by Claude).
They configure engineers, availability, skills, and sprint dates.
The plan-optimizer ECS task (applications/plan_optimizer/) runs Google OR-Tools CP-SAT to assign tickets to engineers respecting dependencies, skills, and capacity.
Results are displayed as a Gantt chart and can be pushed back to Jira (setting story points and labels).
6. Requirements Extraction & Jama Integration
For systems engineering workflows:

A user uploads a specification document.
The REQUIREMENTS agent reads it and extracts candidate requirements using the submit_extraction tool.
A human reviews candidates in the UI (ExtractionDetail).
The JAMA_ENRICH agent assigns Jama item types and fields.
Approved candidates are written to Jama Connect via the change-proposal approval gate.
7. Model Management
The Model Lab (applications/model_admin_api/, applications/model_probe/) lets admins:

Run capability probes against any Bedrock model to measure tool-use, streaming, JSON, and multi-turn abilities.
Maintain a prioritized model catalog in DynamoDB.
Run benchmark evaluations across multiple models on fixture tasks.
The BedrockWithFallback client (applications/shared/bedrock_client.py) uses this catalog at runtime to automatically fall over to the next model if one fails.
8. Key Infrastructure Patterns
Pattern	Implementation
Authentication	AWS Cognito OAuth2 for all UI/API access
Async work	SQS FIFO queues + ECS Fargate for long-running agent tasks
Semantic search	OpenSearch Serverless with Bedrock Titan embeddings
Cost tracking	Every LLM call logs tokens/cost to CloudWatch and DynamoDB
Multi-model fallback	BedrockWithFallback tries models in priority order
Human-in-the-loop	Change proposals gate all external writes
Per-user Atlassian access	OAuth2 tokens stored per-user in DynamoDB, never shared
CI/CD	Self-mutating CDK CodePipeline with manual approval for prod
Summary Flow
User (UI or Teams)
    → API Gateway (Cognito auth)
        → tickets-api Lambda (create/enrich ticket)
            → SQS → ECS Fargate AI Agent
                → ReAct Loop (LLM + Tools)
                    → OpenSearch / GitHub / Jira / Jama / CloudWatch
                → ChangeProposal (human approval gate)
                → GitHub PR
            → DynamoDB Stream → notifier Lambda → Teams thread
Agrippa is designed so that AI does the heavy lifting of exploration, code generation, and analysis, while humans retain control over all writes to external systems and all final approvals.