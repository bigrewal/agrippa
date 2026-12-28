# Agrippa

Open-ended chat runs on Codex. The model running inside the harness interprets the request, chooses from the tools available to that session, and can move from research to implementation in the same conversation. The gateway enforces access to integrations such as Jira, Confluence, and CodeSense. Configured MCP servers extend the tools available to Codex, and skills provide reusable instructions for how to do the work.

Fixed workflows such as sprint planning own their steps, validation, and review. They invoke Codex where interpretation or explanation is useful and use OR-Tools for scheduling.

- [Web application and Codex gateway](applications/agrippa-web/README.md)
- [Sprint scheduling worker](applications/plan_optimizer/requirements.txt)
- [Document parser dependencies](applications/document_processor/requirements.txt)
- [AWS infrastructure](infrastructure/README.md)
- [Interactive Codex workers](infrastructure/README.md#interactive-codex-worker)

Run the web app from `applications/agrippa-web`. Set `AGRIPPA_REPO_DIR` to the repository the gateway should use for chat and proposals. The [capability audit](applications/agrippa-web/docs/capability-gaps/README.md) tracks the integrations inherited from ISE-agrippa.
