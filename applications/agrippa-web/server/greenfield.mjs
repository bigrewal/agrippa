import { ChangeError, changeText } from './external-changes.mjs';
import { GitHubPat, githubRepo } from './github-pat.mjs';
import { ownerId } from './hosted.mjs';

const namePart = /^[a-z\d][a-z\d-]{0,62}$/i;
const subject = /^[\w-]{1,128}$/;
const marker = id => 'Agrippa review ' + id;

export function greenfieldAdapter(raw, issuer, register, fixtureEndpoint) {
  if (!raw) return null;
  const invalid = () => new Error('Configure a GitHub organization, provisioning token, approved subjects, and named repository templates.');
  let value;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  if (!value || !namePart.test(value.organization ?? '') || !Array.isArray(value.subjects) || !value.subjects.length || value.subjects.length > 200 ||
      !value.subjects.every(entry => typeof entry === 'string' && subject.test(entry)) || !Array.isArray(value.templates) ||
      !value.templates.length || value.templates.length > 20) throw invalid();
  const clients = new GitHubPat(value.token, fixtureEndpoint);
  const owners = new Set(value.subjects.map(entry => ownerId(issuer, entry)));
  const templates = new Map();
  for (const entry of value.templates) {
    if (!entry || typeof entry.id !== 'string' || !namePart.test(entry.id) || templates.has(entry.id) ||
        typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 100 ||
        !namePart.test(entry.team ?? '') || !['pull', 'push'].includes(entry.permission ?? 'push')) throw invalid();
    githubRepo(entry.repository);
    templates.set(entry.id, { id: entry.id, label: entry.label.trim(), repository: entry.repository, team: entry.team, permission: entry.permission ?? 'push' });
  }

  async function lookup(repository, signal) {
    try { return await clients.repositoryRecord(repository, signal); }
    catch (error) { if (error.status === 404) return null; throw error; }
  }
  const enabled = owner => owners.has(owner);
  return {
    enabled,
    templates: owner => enabled(owner) ? [...templates.values()].map(({ id, label, team, permission }) =>
      ({ id, label, team, permission, organization: value.organization })) : [],
    restore(owner, change) {
      if (change.status === 'applied' && enabled(owner) && change.internal?.organization === value.organization &&
          templates.has(change.internal.templateId)) register(change.internal.target, owner);
    },
    async prepare(owner, input, signal) {
      const template = templates.get(input?.templateId);
      const name = typeof input?.name === 'string' ? input.name.trim().toLowerCase() : '';
      if (!template || !namePart.test(name)) throw new ChangeError('Choose an approved template and a repository name using letters, numbers and hyphens.');
      const description = changeText(input.description, 'a project description', 200);
      const target = value.organization + '/' + name;
      if (await lookup(target, signal)) throw new ChangeError('This repository name is already in use.', 409);
      if ((await lookup(template.repository, signal))?.is_template !== true) throw new ChangeError('The configured repository template is unavailable.', 409);
      return { title: 'Create private GitHub repository', target, changes: [
        { label: 'Template', before: '', after: template.repository },
        { label: 'Description', before: '', after: description },
        { label: 'Team access', before: '', after: `${template.team} · ${template.permission === 'push' ? 'Write' : 'Read'}` },
      ], internal: { target, organization: value.organization, name, description, templateId: template.id, template } };
    },
    async apply(owner, change, { reconcile, checkpoint }) {
      const item = change.internal;
      const template = templates.get(item.templateId);
      if (item.organization !== value.organization || !template || JSON.stringify(template) !== JSON.stringify(item.template)) {
        throw new ChangeError('The GitHub provisioning policy changed. Create a new proposal.', 409);
      }
      const description = item.description + ' · ' + marker(change.id);
      let repo = await lookup(item.target);
      if (!repo) {
        if (reconcile || item.created) throw new ChangeError('GitHub has not confirmed the new repository. Check its status before opening a new request.', 502);
        repo = await clients.generateRepository(template.repository, {
          owner: value.organization, name: item.name, private: true, description, include_all_branches: false,
        });
      }
      if (repo?.full_name?.toLowerCase() !== item.target.toLowerCase() || repo.private !== true ||
          repo.description !== description || !Number.isSafeInteger(repo.id) || (item.created && repo.id !== item.created)) {
        throw new ChangeError('This name is occupied by a repository that this review cannot verify.', 409);
      }
      if (!item.created) checkpoint({ ...item, created: repo.id });
      await clients.grantTeam(item.target, template.team, template.permission);
      register(item.target, owner);
      return { url: 'https://github.com/' + item.target, repository: item.target };
    },
  };
}
