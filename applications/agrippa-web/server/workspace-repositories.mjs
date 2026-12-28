import { githubRepo } from './github-pat.mjs';
import { ownerId } from './hosted.mjs';

export function workspaceRepositoryAccess(raw, issuer) {
  const entries = new Map();
  if (!raw) return entries;
  const invalid = () => new Error('Configure additional workspace repositories with owner/repository names and allowed Cognito subjects.');
  let input;
  try { input = JSON.parse(raw); } catch { throw invalid(); }
  if (!Array.isArray(input) || input.length > 100) throw invalid();
  for (const entry of input) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid();
    const { repository, subjects } = entry;
    try { githubRepo(repository); } catch { throw invalid(); }
    const key = repository.toLowerCase();
    if (entries.has(key) || !Array.isArray(subjects) || !subjects.length || subjects.length > 200 ||
        subjects.some(subject => typeof subject !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(subject))) throw invalid();
    entries.set(key, new Set(subjects.map(subject => ownerId(issuer, subject))));
  }
  return entries;
}
