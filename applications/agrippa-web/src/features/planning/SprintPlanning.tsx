import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import {
  getPlan, getPlans, runPlan, savePlan, searchPlanningIssues,
  type JiraPlanningApproval, type Plan, type PlanningInput, type PlanningIssue, type PlanningMember,
} from '../../api/planning';
import { ScheduleResults } from './ScheduleResults';
import { RosterControls } from './RosterControls';
import { FeatureGuide } from '../onboarding/FeatureGuide';
import { sprintGuide } from '../onboarding/featureGuides';

const emptyPlan: PlanningInput = { name: '', start: '', end: '', hoursPerDay: 8, issues: [], members: [], dependencies: [] };
type Tab = 'Work' | 'Team' | 'Dependencies' | 'Schedule';

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Planning request failed.';
}

export function SprintPlanning({ hosted, issueKey, jiraConnectionAvailable, onConnectJira, onClearIssue }: {
  hosted: boolean; issueKey: string | null; jiraConnectionAvailable?: boolean; onConnectJira: () => void; onClearIssue: () => void;
}) {
  const initialIssue = issueKey && /^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey) ? issueKey : null;
  const [plans, setPlans] = useState<Plan[]>();
  const [jira, setJira] = useState(false);
  const [jiraWritable, setJiraWritable] = useState(false);
  const [storyPointsAvailable, setStoryPointsAvailable] = useState(false);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<Plan | 'new' | null>(() => initialIssue ? 'new' : null);
  const [refresh, setRefresh] = useState(0);
  const hasJobs = plans?.some(plan => plan.job) ?? false;

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const result = await getPlans(controller.signal);
        if (controller.signal.aborted) return;
        setPlans(result.plans);
        setJira(result.jiraConfigured);
        setJiraWritable(result.jiraWritable ?? result.jiraConfigured);
        setStoryPointsAvailable(!!result.storyPointsAvailable);
        setError('');
      } catch (cause) { if (!controller.signal.aborted) setError(message(cause)); }
      if (!editor && hasJobs && !controller.signal.aborted) timer = window.setTimeout(load, 1600);
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [editor, refresh, hasJobs]);

  return <div className="domain-view">
    <div className="domain-heading">
      <div><h1>Sprint planning</h1><p>Plan Jira work around team capacity and dependencies.</p></div>
      {editor
        ? <button className="domain-secondary" onClick={() => { setEditor(null); if (initialIssue) onClearIssue(); }}>All plans</button>
        : <button className="domain-primary" data-tour="planning" onClick={() => setEditor('new')}><Icon name="plus" /> New plan</button>}
    </div>
    <FeatureGuide items={sprintGuide(hosted)} />
    {hosted && plans && !jira && <div className="jira-config-note">
      {jiraConnectionAvailable ? 'Connect Jira to find issues and generate a schedule.' : 'Ask your workspace administrator to configure the Atlassian connection.'}
      {jiraConnectionAvailable && <button className="domain-secondary" onClick={onConnectJira}>Connect Jira</button>}
    </div>}
    {editor ? <PlanEditor key={editor === 'new' ? initialIssue ?? 'new' : editor.id} initial={editor === 'new' ? null : editor} initialIssue={initialIssue}
      hosted={hosted} jira={jira} jiraWritable={jiraWritable} storyPointsAvailable={storyPointsAvailable} canSchedule={!hosted || jira} />
      : error ? <p role="alert" className="domain-error">{error} <button className="domain-secondary" onClick={() => setRefresh(value => value + 1)}>Retry</button></p>
      : !plans ? <p role="status" className="domain-muted">Loading plans…</p>
      : plans.length ? <div className="domain-list">
        {plans.map(plan => <button className="domain-list-row sprint-plan-row" key={plan.id} onClick={() => setEditor(plan)}>
          <Icon name="plan" /><span className="domain-list-title">{plan.input.name}<small>{plan.input.start} to {plan.input.end}</small></span>
          <span className="domain-pill">{plan.job ? 'In progress' : plan.result ? 'Scheduled' : 'Draft'}</span><span aria-hidden="true">›</span>
        </button>)}
      </div> : <div className="domain-empty">
        <div className="domain-empty-icon"><Icon name="plan" /></div>
        <h2>No sprint plans yet</h2><p>Add work and team availability to generate a schedule.</p>
      </div>}
  </div>;
}

function PlanEditor({ initial, initialIssue, hosted, jira, jiraWritable, storyPointsAvailable, canSchedule }: {
  initial: Plan | null; initialIssue: string | null; hosted: boolean; jira: boolean; jiraWritable: boolean; storyPointsAvailable: boolean; canSchedule: boolean;
}) {
  const [plan, setPlan] = useState(initial);
  const [input, setInput] = useState(() => initial?.input ?? (initialIssue ? {
    ...emptyPlan, issues: [{ key: initialIssue, estimate: null, skills: [], assignee: null }],
  } : emptyPlan));
  const [tab, setTab] = useState<Tab>(initial?.result ? 'Schedule' : 'Work');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(input) !== JSON.stringify(plan?.input);
  const planId = plan?.id;
  const job = plan?.job;
  const locked = pending || !!job;

  useEffect(() => {
    if (!planId || !job) return;
    const id = planId;
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const current = await getPlan(id, controller.signal);
        if (controller.signal.aborted) return;
        setPlan(current);
        setError('');
        if (!current.job) return;
      } catch (cause) { if (!controller.signal.aborted) setError(message(cause)); }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 1400);
    }
    timer = window.setTimeout(refresh, 700);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [planId, job]);

  async function perform(action?: NonNullable<Plan['job']>, approval?: JiraPlanningApproval) {
    if (locked) return;
    setPending(true);
    setError('');
    try {
      let current = plan;
      if (!current || dirty) {
        if (action && action !== 'schedule') throw new Error('Generate a schedule from the updated inputs first.');
        current = await savePlan(input, current);
        setInput(current.input);
        setPlan(current);
      }
      if (action) setPlan(await runPlan(current, action, approval));
    } catch (cause) { setError(message(cause)); }
    finally { setPending(false); }
  }

  function change<K extends keyof PlanningInput>(key: K, value: PlanningInput[K]) {
    setInput(current => ({ ...current, [key]: value }));
  }

  return <>
    <div className="planning-details sprint-plan-details">
      <label>Plan name<input value={input.name} disabled={locked} maxLength={100} onChange={event => change('name', event.target.value)} placeholder="e.g. Platform sprint" /></label>
      <label>Start date<input type="date" value={input.start} disabled={locked} onChange={event => change('start', event.target.value)} /></label>
      <label>End date<input type="date" value={input.end} min={input.start || undefined} disabled={locked} onChange={event => change('end', event.target.value)} /></label>
      <label>Hours per day<input type="number" min="1" max="12" value={input.hoursPerDay} disabled={locked} onChange={event => change('hoursPerDay', Number(event.target.value))} /></label>
    </div>
    <div className="domain-tabs sprint-tabs" role="tablist" aria-label="Plan sections">
      {(['Work', 'Team', 'Dependencies', 'Schedule'] as const).map(item => <button key={item} role="tab" aria-selected={tab === item} onClick={() => setTab(item)}>{item}</button>)}
    </div>
    <div className="sprint-actions">
      <span className="domain-muted" role="status">{job === 'schedule' ? 'Generating schedule…' : job === 'explain' ? 'Codex is explaining the schedule…' : job === 'publish' ? 'Updating Jira…' : dirty ? 'Unsaved plan inputs' : 'Saved'}</span>
      <button className="domain-secondary" disabled={locked || !dirty} onClick={() => void perform()}>Save plan</button>
      <button className="domain-primary" disabled={locked || !canSchedule || !input.issues.length || !input.members.length} onClick={() => { setTab('Schedule'); void perform('schedule'); }}>{plan?.result ? 'Regenerate schedule' : 'Generate schedule'}</button>
    </div>
    {(error || plan?.error) && <p role="alert" className="domain-error">{error || plan?.error}</p>}
    {tab === 'Work' && <Work input={input} jira={jira} storyPointsAvailable={storyPointsAvailable} locked={locked} setInput={setInput} />}
    {tab === 'Team' && <Team members={input.members} locked={locked} hosted={hosted} setInput={setInput} />}
    {tab === 'Dependencies' && <Dependencies input={input} locked={locked} onChange={value => change('dependencies', value)} />}
    {tab === 'Schedule' && <ScheduleResults plan={plan} dirty={dirty} locked={locked} jira={jiraWritable} onRun={perform} />}
  </>;
}

function Work({ input, jira, storyPointsAvailable, locked, setInput }: {
  input: PlanningInput; jira: boolean; storyPointsAvailable: boolean; locked: boolean; setInput: React.Dispatch<React.SetStateAction<PlanningInput>>;
}) {
  const [key, setKey] = useState('');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Awaited<ReturnType<typeof searchPlanningIssues>>>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');

  function add(value: string) {
    const normalized = value.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(normalized) || normalized.length > 80) { setError('Enter an issue key such as ENG-123.'); return; }
    if (input.issues.some(issue => issue.key === normalized)) { setError('This issue is already in the plan.'); return; }
    setInput(current => ({ ...current, issues: [...current.issues, { key: normalized, estimate: null, skills: [], assignee: null }] }));
    setKey('');
    setError('');
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    if (searching || locked || !query.trim()) return;
    setSearching(true);
    setError('');
    setFound(undefined);
    try { setFound(await searchPlanningIssues(query.trim())); }
    catch (cause) { setError(message(cause)); }
    finally { setSearching(false); }
  }

  function update(key: string, changes: Partial<PlanningIssue>) {
    setInput(current => ({ ...current, issues: current.issues.map(issue => issue.key === key ? { ...issue, ...changes } : issue) }));
  }

  return <section className="planning-panel">
    <div className="domain-panel-heading"><div><h2>Work</h2><p>Find Jira issues with Codex or add a known issue key.</p></div></div>
    {jira && <form className="domain-inline sprint-search" onSubmit={search}>
      <input aria-label="Describe Jira work to find" value={query} onChange={event => setQuery(event.target.value)} maxLength={300} placeholder="Describe the Jira work to find" />
      <button className="domain-secondary" disabled={searching || locked || !query.trim()}><Icon name="search" /> {searching ? 'Searching Jira…' : 'Find with Codex'}</button>
    </form>}
    {found && <div className="domain-list">
      {found.length ? found.map(issue => <div className="planning-row" key={issue.key}>
        <a className="domain-key" href={issue.url} target="_blank" rel="noreferrer">{issue.key}</a>
        <span className="planning-row-name">{issue.summary}<small>{issue.status}</small></span>
        <button className="domain-secondary" disabled={locked || input.issues.some(item => item.key === issue.key)} onClick={() => add(issue.key)}>Add {issue.key}</button>
      </div>) : <p className="domain-muted">No matching Jira issues.</p>}
    </div>}
    <form className="domain-inline sprint-search" onSubmit={event => { event.preventDefault(); if (!locked) add(key); }}>
      <input aria-label="Jira issue key" value={key} disabled={locked} onChange={event => setKey(event.target.value)} placeholder="Jira issue key, e.g. ENG-123" />
      <button className="domain-secondary" disabled={locked || !key.trim()}>Add issue</button>
    </form>
    {jira && <div className="sprint-estimate-settings">
      <label className="sprint-check"><input type="checkbox" disabled={locked} checked={!!input.estimateMissing}
        onChange={event => setInput(current => ({ ...current, estimateMissing: event.target.checked }))} /> Fill missing estimates with Codex</label>
      {storyPointsAvailable && <label className="sprint-point-hours">Hours per story point <input type="number" min=".25" max="40"
        step="any" value={input.storyPointHours ?? ''} disabled={locked} placeholder="Optional"
        onChange={event => setInput(current => ({ ...current, storyPointHours: event.target.value === '' ? null : Number(event.target.value) }))} /></label>}
    </div>}
    {error && <p role="alert" className="domain-error">{error}</p>}
    {input.issues.length ? <div className="planning-list">{input.issues.map(issue => <div className="sprint-item" key={issue.key}>
      <div className="domain-detail-heading"><span className="domain-key">{issue.key}</span>
        <button className="domain-icon-button" aria-label={`Remove ${issue.key}`} disabled={locked} onClick={() => setInput(current => ({
          ...current, issues: current.issues.filter(item => item.key !== issue.key),
          dependencies: current.dependencies.filter(item => item.before !== issue.key && item.after !== issue.key),
        }))}>×</button></div>
      <fieldset disabled={locked} className="sprint-fields" aria-label={`Inputs for ${issue.key}`}>
        <label>Estimate in days<input type="number" min=".125" max="63" step="any" value={issue.estimate ?? ''} onChange={event => update(issue.key, { estimate: event.target.value === '' ? null : Number(event.target.value) })} placeholder="Use estimate rules" /></label>
        <label>Required skills<input defaultValue={issue.skills.join(', ')} onChange={event => update(issue.key, { skills: splitSkills(event.target.value) })} placeholder="e.g. Python, AWS" /></label>
        <label>Assign to<select value={issue.assignee ?? ''} onChange={event => update(issue.key, { assignee: event.target.value || null })}>
          <option value="">Any eligible member</option>{input.members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
      </fieldset>
    </div>)}</div> : <div className="planning-empty">No issues added yet.</div>}
  </section>;
}

function splitSkills(value: string) {
  return value.split(',').map(skill => skill.trim()).filter(Boolean);
}

function Team({ members, locked, hosted, setInput }: {
  members: PlanningMember[]; locked: boolean; hosted: boolean; setInput: React.Dispatch<React.SetStateAction<PlanningInput>>;
}) {
  const [name, setName] = useState('');
  const [rosterRevision, setRosterRevision] = useState(0);
  function loadRoster(next: PlanningMember[]) {
    if (locked) return;
    const ids = new Set(next.map(member => member.id));
    setInput(current => ({ ...current, members: next, issues: current.issues.map(issue =>
      issue.assignee && !ids.has(issue.assignee) ? { ...issue, assignee: null } : issue) }));
    setRosterRevision(value => value + 1);
  }
  function add(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || locked) return;
    setInput(current => ({ ...current, members: [...current.members, { id: crypto.randomUUID(), name: name.trim(), skills: [], capacity: 100, leave: [] }] }));
    setName('');
  }
  function update(id: string, fields: Partial<PlanningMember>) {
    setInput(current => ({ ...current, members: current.members.map(member => member.id === id ? { ...member, ...fields } : member) }));
  }

  return <section className="planning-panel">
    <div className="domain-panel-heading"><div><h2>Team</h2><p>Set skills, capacity and days off for each person.</p></div></div>
    <RosterControls members={members} locked={locked} hosted={hosted} onLoad={loadRoster} />
    <form className="domain-inline" onSubmit={add}>
      <input aria-label="Team member name" value={name} disabled={locked} onChange={event => setName(event.target.value)} maxLength={80} placeholder="Team member name" />
      <button className="domain-secondary" disabled={locked || !name.trim()}>Add person</button>
    </form>
    {members.length ? <div className="planning-list" key={rosterRevision}>{members.map(member => <div className="sprint-item" key={member.id}>
      <div className="domain-detail-heading"><strong>{member.name}</strong>
        <button className="domain-icon-button" aria-label={`Remove ${member.name}`} disabled={locked} onClick={() => setInput(current => ({
          ...current, members: current.members.filter(item => item.id !== member.id),
          issues: current.issues.map(issue => issue.assignee === member.id ? { ...issue, assignee: null } : issue),
        }))}>×</button></div>
      <fieldset disabled={locked} className="sprint-fields" aria-label={`Availability for ${member.name}`}>
        <label>Skills<input defaultValue={member.skills.join(', ')} onChange={event => update(member.id, { skills: splitSkills(event.target.value) })} placeholder="e.g. Python, AWS" /></label>
        <label>Capacity %<input type="number" min="0" max="100" value={member.capacity} onChange={event => update(member.id, { capacity: Number(event.target.value) })} /></label>
        <label>Add day off<input type="date" onChange={event => { const value = event.currentTarget.value; if (value) { update(member.id, { leave: [...new Set([...member.leave, value])].sort() }); event.currentTarget.value = ''; } }} /></label>
        {member.leave.length > 0 && <div className="sprint-leave">{member.leave.map(date => <button key={date} className="domain-secondary" aria-label={`Remove day off ${date}`} onClick={() => update(member.id, { leave: member.leave.filter(value => value !== date) })}>{date} ×</button>)}</div>}
      </fieldset>
    </div>)}</div> : <div className="planning-empty">No team members added yet.</div>}
  </section>;
}

function Dependencies({ input, locked, onChange }: { input: PlanningInput; locked: boolean; onChange: (value: PlanningInput['dependencies']) => void }) {
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const valid = before && after && before !== after && !input.dependencies.some(item => item.before === before && item.after === after);

  return <section className="planning-panel">
    <div className="domain-panel-heading"><div><h2>Dependencies</h2><p>A prerequisite must finish before its dependent issue starts.</p></div></div>
    {input.issues.length < 2 ? <div className="planning-empty">Add at least two issues to define dependencies.</div> : <>
      <div className="domain-inline">
        <select aria-label="First issue" value={before} disabled={locked} onChange={event => setBefore(event.target.value)}><option value="">First issue</option>{input.issues.map(issue => <option key={issue.key}>{issue.key}</option>)}</select>
        <span className="domain-muted">before</span>
        <select aria-label="Dependent issue" value={after} disabled={locked} onChange={event => setAfter(event.target.value)}><option value="">Dependent issue</option>{input.issues.map(issue => <option key={issue.key}>{issue.key}</option>)}</select>
        <button className="domain-secondary" disabled={locked || !valid} onClick={() => { onChange([...input.dependencies, { before, after }]); setBefore(''); setAfter(''); }}>Add dependency</button>
      </div>
      {input.dependencies.length > 0 && <div className="planning-list">{input.dependencies.map(item => <div className="planning-row" key={item.before + item.after}>
        <span className="planning-row-name">{item.before} → {item.after}</span>
        <button className="domain-icon-button" disabled={locked} aria-label={`Remove dependency ${item.before} before ${item.after}`} onClick={() => onChange(input.dependencies.filter(entry => entry !== item))}>×</button>
      </div>)}</div>}
    </>}
  </section>;
}
