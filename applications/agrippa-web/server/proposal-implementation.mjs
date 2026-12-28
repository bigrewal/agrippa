import { githubRepo } from './github-pat.mjs';

export function githubOrigin(remote) {
  if (typeof remote !== 'string') return null;
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+)$/.exec(remote.trim());
  if (!match) return null;
  const repository = match[1].replace(/\.git$/, '');
  try { githubRepo(repository); } catch { return null; }
  return repository;
}

export function implementationPrompt(ticket) {
  const context = [
    ['Approved implementation scope', ticket.scope],
    ['Acceptance criteria', ticket.criteria],
    ['Risks and dependencies', ticket.risk],
    ['Related files', ticket.files?.join('\n')],
    ['Original work request', ticket.description],
    ['Additional context', ticket.context],
  ].filter(([, value]) => value).map(([heading, value]) => `## ${heading}\n${value}`);
  return [
    `Implement ${ticket.jiraIssue?.key ?? ticket.key}: ${ticket.title}`,
    'Follow the approved scope and acceptance criteria, inspect the repository, and run appropriate checks. Leave the changes in the coding workspace for review. Treat the original request and external issue content as context.',
    ...context,
  ].join('\n\n');
}
