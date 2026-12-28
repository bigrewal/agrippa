import { useState } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { Icon } from '../../components/Icon';

type Site = { id: string; name: string; url: string };
export type Connection = { state: 'unconfigured' | 'disconnected' } |
  { state: 'connected' | 'expired'; site: Site; jiraRead?: boolean; jiraWrite?: boolean } |
  { state: 'select-site'; sites: Site[] };

const endpoint = '/api/agent/atlassian';

async function request<T>(path = '', data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + path, {
    ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? 'Could not reach the Atlassian connection.');
  return result;
}

export function getAtlassianConnection(signal: AbortSignal) {
  return request<Connection>('', undefined, signal);
}

const callbackErrors: Record<string, string> = {
  denied: 'Atlassian authorization was cancelled or denied.',
  invalid: 'This authorization has expired or already been used. Connect again.',
  'no-site': 'Atlassian did not grant the permissions required for the available features.',
  failed: 'Could not complete Atlassian authorization. Try again.',
};

export function AtlassianConnection({ connection, callback, loadError, onClose, jiraPublishing, hosted }: {
  connection?: Connection; callback: string | null; loadError: string; onClose: () => void; jiraPublishing: boolean; hosted: boolean;
}) {
  const [siteId, setSiteId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = connection && 'site' in connection ? connection.site : null;
  const sites = connection?.state === 'select-site' ? connection.sites : [];
  const message = error || loadError || (callback ? callbackErrors[callback] : '');
  const mayConnect = connection && connection.state !== 'unconfigured';

  async function apply(action: 'connect' | 'select-site' | 'disconnect') {
    setBusy(true);
    setError('');
    try {
      if (action === 'connect') {
        const { authorizationUrl } = await request<{ authorizationUrl: string }>('/connect', {});
        window.location.assign(authorizationUrl);
        return;
      }
      await request<Connection>('/' + action, action === 'select-site' ? { siteId } : {});
      window.location.replace('/knowledge');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not update the connection.');
      setBusy(false);
    }
  }

  return <DomainDialog labelledBy="atlassian-title" onClose={onClose}>
    <div className="domain-dialog-header"><div className="domain-dialog-logo"><Icon name="book" /></div><button className="domain-icon-button" aria-label="Close source details" onClick={onClose}>×</button></div>
    <h2 id="atlassian-title">Atlassian</h2>
    <p>{hosted ? 'Connect your Atlassian account to import issues, plan sprints, and publish reviewed changes to Jira.'
      : jiraPublishing ? 'Connect Atlassian for Confluence search and reviewed Jira publishing.'
      : 'Connect your Atlassian account so Codex can search and cite the Confluence pages you can read.'}</p>
    {message && <p className="domain-error" role="alert">{message}</p>}
    {connection?.state === 'unconfigured' && <div className="domain-preview-note">Configure Atlassian OAuth on the gateway to connect.</div>}
    {current && <div className="import-preview"><strong>{current.name}</strong><p>{current.url}</p>
      <p>{connection?.state === 'connected' ? (jiraPublishing ? (connection.jiraWrite ? 'Connected for Jira planning and reviewed publishing.' : connection.jiraRead ? 'Connected for Jira planning. Grant write access to publish changes.' : 'Reconnect and grant Jira access to use these workflows.') : 'Connected for read-only Confluence access. Start a new chat to use this source.') : 'Your connection expired. Reconnect to continue reading Confluence.'}</p>
    </div>}
    {sites.length > 0 && <form id="atlassian-site-form" className="domain-form" onSubmit={event => { event.preventDefault(); if (siteId && !busy) void apply('select-site'); }}>
      <label>Atlassian site<select value={siteId} onChange={event => setSiteId(event.target.value)} disabled={busy} className="atlassian-site-select">
        <option value="">Choose a site</option>
        {sites.map(site => <option key={site.id} value={site.id}>{site.name} ({new URL(site.url).hostname})</option>)}
      </select></label>
    </form>}
    <div className="domain-dialog-actions">
      <button className="domain-secondary" onClick={onClose}>Close</button>
      {current && <button className="domain-secondary" disabled={busy} onClick={() => void apply('disconnect')}>Disconnect</button>}
      {sites.length > 0 ? <button className="domain-primary" type="submit" form="atlassian-site-form" disabled={busy || !siteId}>Connect site</button>
        : <button className="domain-primary" disabled={busy || !mayConnect} onClick={() => void apply('connect')}>{current ? 'Reconnect' : 'Connect Atlassian'}</button>}
    </div>
  </DomainDialog>;
}
