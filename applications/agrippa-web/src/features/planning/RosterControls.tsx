import { useEffect, useState, type FormEvent } from 'react';
import { getPlanningRosters, joinPlanningRoster, savePlanningRoster, sharePlanningRoster, type PlanningMember, type PlanningRoster } from '../../api/planning';
import { DomainDialog } from '../../components/DomainDialog';

type Dialog = 'save' | 'update' | 'share' | 'join';

export function RosterControls({ members, locked, hosted, onLoad }: {
  members: PlanningMember[]; locked: boolean; hosted: boolean; onLoad: (members: PlanningMember[]) => void;
}) {
  const [rosters, setRosters] = useState<PlanningRoster[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const selected = rosters.find(roster => roster.id === selectedId);
  const disabled = locked || busy;

  useEffect(() => {
    const controller = new AbortController();
    void getPlanningRosters(controller.signal).then(value => {
      if (!controller.signal.aborted) setRosters(value);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, []);

  function open(next: Dialog) {
    setText(next === 'update' ? selected?.name ?? '' : '');
    setError('');
    setStatus('');
    setDialog(next);
  }

  function close() {
    if (!busy) { setDialog(null); setError(''); }
  }

  async function modify(request: () => Promise<PlanningRoster>, success: string, dismiss = true) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const roster = await request();
      setRosters(previous => [...previous.filter(item => item.id !== roster.id), roster].sort((a, b) => a.name.localeCompare(b.name)));
      setSelectedId(roster.id);
      setStatus(success);
      if (dismiss) setDialog(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the roster.');
      void getPlanningRosters().then(setRosters).catch(() => {});
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || !text.trim()) return;
    if (dialog === 'join') void modify(() => joinPlanningRoster(text.trim()), 'Roster added. Select Load roster to use it in this plan.');
    else if (dialog === 'save' || (dialog === 'update' && selected?.editable)) {
      void modify(() => savePlanningRoster(text.trim(), members, dialog === 'update' ? selected : undefined), 'Roster saved.');
    }
  }

  async function copyInvite(code: string) {
    try { await navigator.clipboard.writeText(code); setStatus('Invite code copied.'); }
    catch { setStatus('Select and copy the invite code manually.'); }
  }

  const title = dialog === 'share' ? 'Share roster' : dialog === 'join' ? 'Join a roster' : dialog === 'update' ? 'Update roster' : 'Save as roster';
  return <div className="sprint-rosters">
    <div className="domain-inline">
      <select aria-label="Saved roster" value={selectedId} disabled={disabled || !rosters.length} onChange={event => { setSelectedId(event.target.value); setStatus(''); }}>
        <option value="">Saved rosters</option>
        {rosters.map(roster => <option key={roster.id} value={roster.id}>{roster.name}{!roster.editable ? ' (shared)' : ''}</option>)}
      </select>
      <button className="domain-secondary" disabled={disabled || !selected} onClick={() => {
        if (selected) { onLoad(selected.members); setStatus(`Loaded ${selected.name} into this plan.`); }
      }}>Load roster</button>
      <button className="domain-secondary" disabled={disabled || !members.length} onClick={() => open('save')}>Save as roster</button>
      {selected?.editable && <button className="domain-secondary" disabled={disabled || !members.length} onClick={() => open('update')}>Update roster</button>}
      {hosted && selected?.editable && <button className="domain-secondary" disabled={disabled} onClick={() => open('share')}>Share</button>}
      {hosted && <button className="domain-secondary" disabled={disabled} onClick={() => open('join')}>Join roster</button>}
    </div>
    {!dialog && error && <p className="domain-error" role="alert">{error}</p>}
    {!dialog && status && <p className="domain-muted" role="status">{status}</p>}
    {dialog && <DomainDialog labelledBy="sprint-roster-title" onClose={close}>
      <h2 id="sprint-roster-title">{title}</h2>
      {dialog === 'share' && selected?.editable ? <>
        <p>Anyone signed into this Agrippa workspace with the code can copy this roster, including skills, capacity and days off. Invite codes expire after seven days.</p>
        {selected.invite && <div className="domain-inline"><input aria-label="Roster invite code" readOnly value={selected.invite.code} />
          <button className="domain-secondary" disabled={disabled} onClick={() => void copyInvite(selected.invite!.code)}>Copy code</button></div>}
        {!!selected.readerCount && <p className="domain-muted">Shared with {selected.readerCount} {selected.readerCount === 1 ? 'person' : 'people'}.</p>}
        {status && <p className="domain-muted" role="status">{status}</p>}
        <div className="domain-dialog-actions">
          {(selected.invite || !!selected.readerCount) && <button className="domain-secondary" disabled={disabled} onClick={() => void modify(() => sharePlanningRoster(selected, 'revoke'), 'Roster sharing ended.', false)}>Stop sharing</button>}
          {!selected.invite && <button className="domain-secondary" disabled={disabled} onClick={() => void modify(() => sharePlanningRoster(selected, 'invite'), 'Invite code ready.', false)}>Create invite code</button>}
          <button className="domain-primary" disabled={busy} onClick={close}>Done</button>
        </div>
      </> : <form onSubmit={submit}>
        <p>{dialog === 'join' ? 'Enter the invite code from a teammate.' : 'Save this plan’s team, skills, capacity and days off for reuse.'}</p>
        <div className="domain-inline"><input aria-label={dialog === 'join' ? 'Roster invite code' : 'Roster name'} value={text}
          disabled={disabled} maxLength={100} onChange={event => setText(event.target.value)} placeholder={dialog === 'join' ? 'Invite code' : 'e.g. Platform team'} /></div>
        <div className="domain-dialog-actions"><button type="button" className="domain-secondary" disabled={busy} onClick={close}>Cancel</button>
          <button className="domain-primary" disabled={disabled || !text.trim()}>{busy ? 'Saving…' : dialog === 'join' ? 'Join roster' : 'Save roster'}</button></div>
      </form>}
      {error && <p className="domain-error" role="alert">{error}</p>}
    </DomainDialog>}
  </div>;
}
