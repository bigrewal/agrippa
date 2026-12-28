import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPlanningIssues, JiraReadError } from './jira-search.mjs';
import { jiraOriginalEstimate, updatePlanEstimate, updatePlanLabel } from './planning-jira.mjs';
import { PlanningRosters } from './planning-rosters.mjs';

const day = 86_400_000;
const reviewLifetime = 15 * 60_000;
const identifier = /^[a-zA-Z0-9_-]{1,80}$/;
const issueKey = /^[A-Z][A-Z0-9_]*-\d+$/;
const planId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const solverFile = fileURLToPath(new URL('../../plan_optimizer/solve.py', import.meta.url));
const localPython = fileURLToPath(new URL('../../plan_optimizer/.venv/bin/python', import.meta.url));

class PlanningError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function string(value, max, label, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) throw new PlanningError(`Enter a valid ${label}.`);
  return value.trim();
}

function array(value, max, label) {
  if (!Array.isArray(value) || value.length > max) throw new PlanningError(`Provide at most ${max} ${label}.`);
  return value;
}

function dayNumber(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new PlanningError('Enter valid calendar dates.');
  const number = Date.parse(value);
  if (!Number.isFinite(number) || new Date(number).toISOString().slice(0, 10) !== value) throw new PlanningError('Enter valid calendar dates.');
  return number;
}

function skills(value) {
  return [...new Set(array(value ?? [], 15, 'skills').map(part => string(part, 40, 'skill').toLowerCase()))];
}

function unique(values, message) {
  if (new Set(values).size !== values.length) throw new PlanningError(message);
}

function sanitizeMembers(value) {
  const members = array(value, 15, 'team members').map(item => {
    if (typeof item?.id !== 'string' || !identifier.test(item.id)) throw new PlanningError('Invalid team member ID.');
    if (!Number.isInteger(item.capacity) || item.capacity < 0 || item.capacity > 100) throw new PlanningError('Capacity must be a percentage from 0 to 100.');
    const leave = [...new Set(array(item.leave ?? [], 63, 'leave dates'))];
    for (const date of leave) dayNumber(date);
    return { id: item.id, name: string(item.name, 80, 'team member name'), skills: skills(item.skills), capacity: item.capacity, leave };
  });
  unique(members.map(member => member.id), 'Duplicate team member ID.');
  return members;
}

function sanitize(input) {
  const name = string(input?.name, 100, 'plan name');
  const start = dayNumber(input?.start), end = dayNumber(input?.end);
  if (end < start || end - start > 62 * day) throw new PlanningError('Choose a sprint date range of up to 63 calendar days.');
  let weekday = false;
  for (let date = start; date <= end; date += day) {
    const weekdayNumber = new Date(date).getUTCDay();
    if (weekdayNumber > 0 && weekdayNumber < 6) weekday = true;
  }
  if (!weekday) throw new PlanningError('Include at least one weekday in the sprint.');
  const hoursPerDay = input.hoursPerDay ?? 8;
  if (!Number.isInteger(hoursPerDay) || hoursPerDay < 1 || hoursPerDay > 12) throw new PlanningError('Enter 1–12 working hours per day.');
  const storyPointHours = input.storyPointHours ?? null;
  if (storyPointHours !== null && (!Number.isFinite(storyPointHours) || storyPointHours < .25 || storyPointHours > 40)) {
    throw new PlanningError('Enter between 0.25 and 40 hours per story point.');
  }
  if (input.estimateMissing !== undefined && typeof input.estimateMissing !== 'boolean') throw new PlanningError('Choose whether Codex should fill in missing estimates.');

  const members = sanitizeMembers(input.members);
  const memberIds = new Set(members.map(member => member.id));
  const issues = array(input.issues, 60, 'issues').map(item => {
    const key = string(item?.key, 80, 'Jira issue key').toUpperCase();
    if (!issueKey.test(key)) throw new PlanningError('Enter an issue key such as ENG-123.');
    const estimate = item.estimate ?? null;
    if (estimate !== null && (!Number.isFinite(estimate) || estimate < .125 || estimate > 63)) throw new PlanningError('Enter an estimate between 0.125 and 63 days.');
    const assignee = item.assignee || null;
    if (assignee && !memberIds.has(assignee)) throw new PlanningError('Choose a team member from this plan.');
    return { key, estimate, skills: skills(item.skills), assignee };
  });
  unique(issues.map(issue => issue.key), 'An issue can only occur once.');
  const graph = new Map(issues.map(issue => [issue.key, []]));
  const dependencies = array(input.dependencies, 150, 'dependencies').map(item => {
    if (!item || item.before === item.after || !graph.has(item.before) || !graph.has(item.after)) throw new PlanningError('Dependencies must refer to two distinct issues in this plan.');
    graph.get(item.before).push(item.after);
    return { before: item.before, after: item.after };
  });
  unique(dependencies.map(item => item.before + ':' + item.after), 'A dependency can only occur once.');
  const visiting = new Set(), visited = new Set();
  function visit(key) {
    if (visiting.has(key)) throw new PlanningError('The dependencies contain a cycle.');
    if (visited.has(key)) return;
    visiting.add(key);
    for (const next of graph.get(key)) visit(next);
    visiting.delete(key);
    visited.add(key);
  }
  for (const key of graph.keys()) visit(key);
  return { name, start: input.start, end: input.end, members, issues, dependencies, hoursPerDay,
    ...(storyPointHours !== null && { storyPointHours }), ...(input.estimateMissing && { estimateMissing: true }) };
}

function solve(input) {
  const python = process.env.AGRIPPA_PLAN_PYTHON || (existsSync(localPython) ? localPython : 'python3');
  return new Promise((resolve, reject) => {
    const child = spawn(python, [solverFile], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' },
    });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > 2_000_000) child.kill('SIGKILL');
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
    child.stdin.on('error', () => {});
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr || 'OR-Tools stopped before returning a schedule.'));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('OR-Tools returned an invalid result.')); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export class Planning {
  constructor(directory, jira, runAgent, storyPointField) {
    this.dir = directory;
    this.jira = jira;
    this.runAgent = runAgent;
    if (storyPointField && !/^customfield_\d{1,9}$/.test(storyPointField)) throw new Error('Configure a valid Jira story points field ID.');
    this.storyPointField = storyPointField;
    this.activeSearches = 0;
    this.activeJobs = new Set();
    this.rosters = new PlanningRosters(join(directory, 'rosters'), sanitizeMembers);
    this.jiraReviews = new Map();
    this.jiraWrites = new Map();
  }

  directory(owner) {
    return owner ? join(this.dir, owner) : this.dir;
  }

  get(id, owner) {
    if (!planId.test(id)) return null;
    let plan;
    try { plan = JSON.parse(readFileSync(join(this.directory(owner), id + '.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (plan.job && !this.activeJobs.has(id)) {
      return this.save({ ...plan, job: null, error: 'The gateway stopped during this operation. Try again.' }, owner);
    }
    return plan;
  }

  list(owner) {
    let files;
    try { files = readdirSync(this.directory(owner)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return files.filter(name => name.endsWith('.json'))
      .map(name => this.get(name.slice(0, -5), owner)).filter(Boolean)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  save(plan, owner) {
    const directory = this.directory(owner);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, plan.id + '.json');
    const next = { ...plan, version: plan.version + 1, updatedAt: new Date().toISOString() };
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    return next;
  }

  create(input, owner) {
    return this.save({
      id: randomUUID(), version: 0, input: sanitize(input), result: null, explanation: null,
      job: null, error: null, jiraSite: null, jiraTouched: [], publication: null,
    }, owner);
  }

  update(plan, input, owner) {
    return this.save({ ...plan, input: sanitize(input), result: null, explanation: null, error: null }, owner);
  }

  labelReview(plan, jira) {
    if (!plan.result) throw new PlanningError('Generate a schedule before reviewing Jira changes.', 409);
    if (!jira) throw new PlanningError('Connect Jira before publishing.', 503);
    if ((plan.jiraSite && plan.jiraSite !== jira.base) || (plan.jiraSiteId && plan.jiraSiteId !== jira.siteId)) throw new PlanningError('Reconnect the Jira site previously used for this plan.', 409);
    const add = plan.result.assignments.filter(issue => issue.url?.startsWith(jira.base + '/browse/')).map(issue => issue.key);
    const remove = plan.jiraTouched.filter(key => !add.includes(key));
    if (!add.length && !remove.length) throw new PlanningError('This schedule has no Jira issues to update.', 409);
    const label = 'agrippa-plan-' + plan.id;
    return { version: plan.version, label, add, remove, jiraUrl: jira.base + '/issues/?jql=' + encodeURIComponent(`labels = "${label}"`) };
  }

  async preview(plan, owner, jira) {
    const review = this.labelReview(plan, jira);
    const candidates = plan.result.assignments.filter(issue => review.add.includes(issue.key) && ['Manual', 'Codex'].includes(issue.estimateSource));
    const estimates = [], unavailable = [];
    for (let offset = 0; offset < candidates.length; offset += 6) {
      await Promise.all(candidates.slice(offset, offset + 6).map(async issue => {
        try {
          const currentSeconds = await jiraOriginalEstimate(jira, issue.key);
          const proposedSeconds = Math.max(1, Math.round(issue.estimate * plan.input.hoursPerDay * 60)) * 60;
          if (currentSeconds !== proposedSeconds) estimates.push({ key: issue.key, currentSeconds, proposedSeconds, source: issue.estimateSource });
        } catch { unavailable.push(issue.key); }
      }));
    }
    const current = this.get(plan.id, owner);
    if (current?.version !== plan.version || current.job) throw new PlanningError('This plan changed. Reload it before continuing.', 409);
    const estimateReviewId = randomUUID();
    const now = Date.now();
    for (const [id, item] of this.jiraReviews) {
      if (item.expiresAt <= now || this.jiraReviews.size >= 256) this.jiraReviews.delete(id);
    }
    estimates.sort((left, right) => left.key.localeCompare(right.key));
    this.jiraReviews.set(estimateReviewId, { planId: plan.id, version: plan.version, owner, site: jira.base, connection: jira.connectionId,
      expiresAt: now + reviewLifetime, estimates });
    return { ...review, estimateReviewId, estimates, unavailable: unavailable.sort() };
  }

  approvedEstimates(plan, owner, jira, input) {
    if (input.estimateKeys === undefined) return [];
    const keys = array(input.estimateKeys, 60, 'estimate selections');
    unique(keys, 'Choose each estimate only once.');
    if (!keys.length) return [];
    const review = this.jiraReviews.get(input.estimateReviewId);
    if (!review || review.expiresAt <= Date.now() || review.planId !== plan.id || review.version !== plan.version ||
        review.owner !== owner || review.site !== jira.base || review.connection !== jira.connectionId) {
      throw new PlanningError('Review the current Jira estimates before publishing them.', 409);
    }
    const approved = review.estimates.filter(issue => keys.includes(issue.key));
    if (approved.length !== keys.length) throw new PlanningError('Choose only estimates from the Jira review.');
    return approved;
  }

  async writeJiraIssue(jira, key, write) {
    const target = jira.base + '/' + key;
    const previous = this.jiraWrites.get(target);
    const pending = Promise.resolve(previous).catch(() => {}).then(write);
    this.jiraWrites.set(target, pending);
    try { return await pending; }
    finally { if (this.jiraWrites.get(target) === pending) this.jiraWrites.delete(target); }
  }

  run(plan, operation, owner, jira, input) {
    if (operation === 'schedule' && (!plan.input.issues.length || !plan.input.members.length)) throw new PlanningError('Add at least one issue and team member.');
    if (operation === 'explain' && !plan.result) throw new PlanningError('Generate a schedule before asking Codex to explain it.');
    if (this.activeJobs.size >= 2) throw new PlanningError('Two planning operations are running. Try again shortly.', 429);
    const review = operation === 'publish' ? { ...this.labelReview(plan, jira), estimates: this.approvedEstimates(plan, owner, jira, input) } : null;
    const started = this.save({ ...plan, job: operation, error: null }, owner);
    this.activeJobs.add(plan.id);
    void this.finish(started, operation, review, owner, jira)
      .catch(error => console.error('Could not save sprint planning result:', error.message))
      .finally(() => this.activeJobs.delete(plan.id));
    return started;
  }

  async finish(plan, operation, review, owner, jira) {
    try {
      if (operation === 'schedule') {
        const { hoursPerDay, storyPointHours } = plan.input;
        const jiraIssues = new Map((await getPlanningIssues(jira, plan.input.issues.map(item => item.key), storyPointHours ? this.storyPointField : undefined)).map(item => [item.key, item]));
        const issues = plan.input.issues.map(item => {
          const issue = jiraIssues.get(item.key);
          if (owner && !issue) throw new JiraReadError(`Jira issue ${item.key} is unavailable on the connected site.`, 404);
          const jiraDays = issue?.originalEstimateSeconds ? issue.originalEstimateSeconds / (3600 * hoursPerDay) : null;
          const pointDays = storyPointHours && issue?.storyPoints ? issue.storyPoints * storyPointHours / hoursPerDay : null;
          return {
            ...item, title: issue?.summary || item.key, url: issue?.url ?? null, priority: issue?.priority ?? 'Medium',
            days: item.estimate ?? jiraDays ?? pointDays ?? 1,
            estimateSource: item.estimate ? 'Manual' : jiraDays ? 'Jira' : pointDays ? 'Story points' : 'Default',
          };
        });
        const missing = plan.input.estimateMissing ? issues.filter(item => item.estimateSource === 'Default' && jiraIssues.has(item.key)) : [];
        let estimateWarning;
        if (missing.length) {
          try {
            const proposed = await this.runAgent('estimate', { hoursPerDay, issues: missing.map(({ key }) => {
              const issue = jiraIssues.get(key);
              return { key, summary: issue.summary.slice(0, 240), description: issue.description.slice(0, 800) };
            }) }, undefined, jira);
            const estimates = new Map(proposed.map(({ key, days }) => [key, days]));
            for (const item of missing) {
              if (estimates.has(item.key)) Object.assign(item, { days: estimates.get(item.key), estimateSource: 'Codex' });
            }
            if (estimates.size < missing.length) estimateWarning = 'One workday was used where Codex could not suggest an estimate.';
          } catch { estimateWarning = 'Codex estimates were unavailable. The schedule used one workday where estimates were missing.'; }
        }
        const result = await solve({ ...plan.input, issues });
        if (estimateWarning) result.estimateWarning = estimateWarning;
        this.save({ ...plan, job: null, result, explanation: null, ...(jira?.siteId && { jiraSiteId: jira.siteId }) }, owner);
      } else if (operation === 'explain') {
        const explanation = await this.runAgent('explain', { result: plan.result, dependencies: plan.input.dependencies });
        this.save({ ...plan, job: null, explanation }, owner);
      } else {
        await this.publish(plan, review, owner, jira);
      }
    } catch (error) {
      const latest = this.get(plan.id, owner);
      const message = error instanceof JiraReadError ? error.message : operation === 'schedule'
        ? 'Could not generate a schedule. Check the OR-Tools runtime and try again.'
        : operation === 'explain' ? 'Codex could not explain the schedule. Try again.' : 'Jira publishing stopped. Review and retry to reconcile the updates.';
      if (latest?.job === operation) this.save({ ...latest, job: null, error: message }, owner);
      console.error('Sprint planning operation failed:', error.message);
    }
  }

  async publish(plan, review, owner, jira) {
    const failed = [];
    const touched = new Set(plan.jiraTouched);
    let confirmed = 0;
    let current = plan;
    for (const [keys, adding] of [[review.add, true], [review.remove, false]]) {
      for (const key of keys) {
        // Persist the intent before a write so a lost response can be reconciled.
        if (adding) touched.add(key);
        current = this.save({ ...current, jiraSite: jira.base, jiraTouched: [...touched] }, owner);
        try {
          await this.writeJiraIssue(jira, key, () => updatePlanLabel(jira, key, review.label, adding));
          if (!adding) touched.delete(key);
          confirmed++;
        } catch { failed.push(key); }
      }
    }
    const estimates = [];
    for (const estimate of review.estimates) {
      const status = await this.writeJiraIssue(jira, estimate.key, () => updatePlanEstimate(jira, estimate)).catch(() => 'failed');
      estimates.push({ ...estimate, status });
    }
    this.save({ ...current, job: null, jiraTouched: [...touched], publication: {
      label: review.label, jiraUrl: review.jiraUrl, confirmed, failed, estimates,
    }, error: failed.length || estimates.some(item => item.status !== 'confirmed')
      ? 'Some Jira updates need another review.' : null }, owner);
  }

  async route(request, response, {
    body, json, owner, jiraFor = () => this.jira, jiraConfigured = !!this.jira, jiraWritable = !!this.jira,
  }) {
    const method = request.method;
    const path = request.url;
    const match = /^\/api\/agent\/plans\/([a-f0-9-]+)(?:\/(schedule|explain|jira-preview|publish))?$/.exec(path);
    try {
      if (await this.rosters.route(request, response, { body, json, owner })) return true;
      if (!match && path !== '/api/agent/plans' && path !== '/api/agent/plans/jira-search') return false;
      if (path === '/api/agent/plans/jira-search' && method === 'POST') {
        const data = await body(request);
        const query = string(data?.query, 300, 'Jira search request');
        if (this.activeSearches >= 2) throw new PlanningError('Too many Jira searches are running. Try again shortly.', 429);
        this.activeSearches++;
        try {
          const jira = await jiraFor();
          if (!jira) throw new PlanningError('Connect Jira to search with Codex.', 503);
          json(response, 200, { issues: await this.runAgent('search', { query }, undefined, jira) });
        }
        finally { this.activeSearches--; }
        return true;
      }
      if (path === '/api/agent/plans') {
        if (method === 'GET') json(response, 200, { plans: this.list(owner), jiraConfigured, jiraWritable, storyPointsAvailable: !!this.storyPointField });
        else if (method === 'POST') json(response, 201, { plan: this.create(await body(request), owner) });
        else throw new PlanningError('Method unavailable.', 405);
        return true;
      }
      if (!match) throw new PlanningError('Method unavailable.', 405);
      const [, id, operation] = match;
      const input = ['POST', 'PATCH'].includes(method) ? await body(request) : null;
      const plan = this.get(id, owner);
      if (!plan) throw new PlanningError('Plan not found.', 404);
      if (!operation && method === 'GET') json(response, 200, { plan });
      else if (operation === 'jira-preview' && method === 'GET') {
        if (plan.job) throw new PlanningError('Wait for this plan’s current operation to finish.', 409);
        const jira = await jiraFor({ write: true, siteId: plan.jiraSiteId });
        json(response, 200, { review: await this.preview(plan, owner, jira) });
      } else {
        if (input?.version !== plan.version) throw new PlanningError('This plan changed. Reload it before continuing.', 409);
        if (plan.job) throw new PlanningError('Wait for this plan’s current operation to finish.', 409);
        if (!operation && method === 'PATCH') json(response, 200, { plan: this.update(plan, input.input, owner) });
        else if (method === 'POST' && ['schedule', 'explain', 'publish'].includes(operation)) {
          const jira = operation === 'explain' ? null : await jiraFor({ write: operation === 'publish', siteId: plan.jiraSiteId });
          const current = this.get(id, owner);
          if (current.version !== plan.version || current.job) throw new PlanningError('This plan changed. Reload it before continuing.', 409);
          json(response, 202, { plan: this.run(current, operation, owner, jira, input) });
        } else throw new PlanningError('Method unavailable.', 405);
      }
    } catch (error) {
      const expected = error instanceof PlanningError || error instanceof JiraReadError;
      if (!expected) console.error('Sprint planning request failed:', error.message);
      json(response, expected ? error.status : 502, { error: expected ? error.message : 'Could not complete this planning request. Try again.' });
    }
    return true;
  }
}
