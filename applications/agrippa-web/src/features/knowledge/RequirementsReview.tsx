import { useState } from 'react';
import { DomainDialog } from '../../components/DomainDialog';

const candidates = [
  { id: 'REQ-01', text: 'The release dashboard shall display the latest build status for each release.', verdict: 'Ready', section: '§ 2.1 · Build visibility', quote: 'Show the most recent build state next to each release in the dashboard.', issue: '' },
  { id: 'REQ-02', text: 'The release dashboard shall refresh build status regularly.', verdict: 'Needs clarification', section: '§ 2.2 · Refresh', quote: 'The build indicator should refresh periodically while the dashboard is open.', issue: 'The source does not specify a refresh interval.' },
  { id: 'REQ-03', text: 'The release dashboard shall identify builds whose status is unavailable.', verdict: 'Ready', section: '§ 2.3 · Unavailable data', quote: 'If no build state is available, show an unavailable indicator alongside the release.', issue: '' },
];

export function RequirementsReview({ onClose }: { onClose: () => void }) {
  const [active, setActive] = useState(candidates[0].id);
  const [included, setIncluded] = useState<string[]>([candidates[0].id, candidates[2].id]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [destination, setDestination] = useState<'Jama' | 'Jira'>('Jama');
  const [review, setReview] = useState(false);
  const [target, setTarget] = useState('');
  const [parent, setParent] = useState('');
  const [itemType, setItemType] = useState('System requirement');
  const [epic, setEpic] = useState('Release visibility');
  const candidate = candidates.find(item => item.id === active) ?? candidates[0];
  const currentText = edits[active] ?? candidate.text;
  const selectionValid = included.length > 0 && candidates.every(item => !included.includes(item.id) || (edits[item.id] ?? item.text).trim());

  function toggle(id: string) {
    setIncluded(current => current.includes(id) ? current.filter(key => key !== id) : [...current, id]);
  }

  if (review) return <DomainDialog labelledBy="requirements-transfer-title" onClose={onClose} wide>
    <div className="domain-detail-heading"><span className="domain-key">Example extraction</span><button className="domain-icon-button" aria-label="Close review" onClick={onClose}>×</button></div>
    <h2 id="requirements-transfer-title">{destination === 'Jama' ? 'Review Jama items' : 'Review Jira proposal'}</h2>
    <p>{included.length} selected {included.length === 1 ? 'requirement' : 'requirements'} · Sample data</p>
    <div className="domain-form domain-form-spaced">
      <label>{destination} project<input value={target} onChange={event => setTarget(event.target.value)} placeholder={destination === 'Jama' ? 'e.g. Release platform' : 'e.g. PLATFORM'} /></label>
      {destination === 'Jama' ? <>
        <label>Parent item <span>Optional</span><input value={parent} onChange={event => setParent(event.target.value)} /></label>
        <label>Item type<input value={itemType} onChange={event => setItemType(event.target.value)} /></label>
      </> : <label>Epic title<input value={epic} onChange={event => setEpic(event.target.value)} /></label>}
    </div>
    <div className="domain-list">{candidates.filter(item => included.includes(item.id)).map(item => <div className="domain-static-row" key={item.id}>
      <span className="domain-key">{item.id}</span><span className="domain-list-title">{edits[item.id] ?? item.text}<small>{item.section}{destination === 'Jira' ? ' · Child issue' : ''}</small></span>
    </div>)}</div>
    <div className="domain-dialog-actions">
      <button className="domain-secondary" onClick={() => setReview(false)}>Back to candidates</button>
      <button className="domain-primary" disabled>{destination === 'Jama' ? 'Create Jama items' : 'Create Jira epic and issues'}</button>
    </div>
  </DomainDialog>;

  return <DomainDialog labelledBy="requirements-review-title" onClose={onClose} wide>
    <div className="domain-detail-heading"><span className="domain-key">Example extraction · Release dashboard specification</span><button className="domain-icon-button" aria-label="Close review" onClick={onClose}>×</button></div>
    <h2 id="requirements-review-title">Review requirements</h2>
    <p>Select the candidates to transfer. Edits are temporary.</p>
    <div className="requirement-layout">
      <ul className="requirement-list" aria-label="Requirement candidates">{candidates.map(item => <li key={item.id}>
        <input type="checkbox" aria-label={`Include ${item.id}`} checked={included.includes(item.id)} onChange={() => toggle(item.id)} />
        <button aria-pressed={item.id === active} onClick={() => setActive(item.id)}><span className="domain-key">{item.id}</span><small>{item.verdict}</small></button>
      </li>)}</ul>
      <div className="requirement-evidence">
        <div className="domain-form"><label>Requirement text<textarea rows={4} value={currentText} onChange={event => setEdits(current => ({ ...current, [active]: event.target.value }))} /></label></div>
        {candidate.issue && <p className="domain-warning">{candidate.issue}</p>}
        <details className="requirement-source" key={active} open>
          <summary>{candidate.section}</summary><blockquote>{candidate.quote}</blockquote>
        </details>
        {currentText !== candidate.text && <button className="domain-secondary" onClick={() => setEdits(current => ({ ...current, [active]: candidate.text }))}>Restore original</button>}
      </div>
    </div>
    <div className="domain-dialog-actions requirement-actions">
      <span role="status">{included.length} of {candidates.length} selected</span>
      <button className="domain-secondary" disabled={!selectionValid} onClick={() => { setDestination('Jama'); setTarget(''); setReview(true); }}>Review for Jama</button>
      <button className="domain-primary" disabled={!selectionValid} onClick={() => { setDestination('Jira'); setTarget(''); setReview(true); }}>Review Jira proposal</button>
    </div>
  </DomainDialog>;
}
