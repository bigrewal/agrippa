import { useState } from 'react';
import type { AgentInteraction, InteractionResponse } from '../../api/agent';

export function InteractionCard({ interaction, responding, onRespond }: { interaction: AgentInteraction; responding: boolean; onRespond: (response: InteractionResponse) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, boolean>>({});
  const [minimized, setMinimized] = useState(false);
  const question = interaction.kind === 'question';
  const elicitation = interaction.kind === 'elicitation' ? interaction.elicitation : undefined;
  const populated = Object.fromEntries(Object.entries(answers).filter(([, value]) => value.trim()));
  function choose(id: string, value: string, other = false) {
    setCustom(previous => ({ ...previous, [id]: other }));
    setAnswers(previous => ({ ...previous, [id]: value }));
  }
  return <section className="interaction-card" aria-label={question ? 'Agent question' : elicitation ? 'MCP request' : 'Approval request'}>
    <div className="interaction-heading"><span>{question ? 'Question' : elicitation ? `${elicitation.serverName} request` : 'Approval required'}</span><button aria-label={minimized ? 'Expand request' : 'Minimize request'} onClick={() => setMinimized(!minimized)}>{minimized ? '+' : '−'}</button></div>
    {!minimized && (elicitation ? <>
      <div className="approval-body"><p>{elicitation.message}</p>
        {elicitation.mode === 'url' && elicitation.url && <a href={elicitation.url} target="_blank" rel="noopener noreferrer">Open request ↗</a>}
        {elicitation.mode === 'form' && Object.entries(elicitation.schema?.properties ?? {}).map(([key, field]) => <label className="interaction-question" key={key}>{field.title || key}{elicitation.schema?.required?.includes(key) ? ' *' : ''}{field.description && <small>{field.description}</small>}
          {field.type === 'boolean' || field.enum ? <select className="interaction-input" value={answers[key] ?? ''} onChange={event => choose(key, event.target.value)}><option value="">Choose…</option>{(field.type === 'boolean' ? ['true', 'false'] : field.enum ?? []).map(value => <option key={value} value={value}>{value}</option>)}</select>
            : <input className="interaction-input" type={field.format === 'password' ? 'password' : field.type === 'number' || field.type === 'integer' ? 'number' : 'text'} value={answers[key] ?? ''} onChange={event => choose(key, event.target.value)} />}
        </label>)}
      </div>
      <div className="interaction-actions"><button disabled={responding} onClick={() => onRespond({action:'cancel'})}>Cancel</button><button disabled={responding} onClick={() => onRespond({action:'decline'})}>Decline</button><button className="interaction-primary" disabled={responding || !!elicitation.schema?.required?.some(key => !answers[key]?.trim())} onClick={() => onRespond({action:'accept',content:populated})}>Continue</button></div>
    </> : question ? <>
      {interaction.questions?.map(q => <fieldset key={q.id} className="interaction-question"><legend>{q.question}</legend>
        {q.options?.map((option, index) => <label key={option.label} className={`interaction-option ${answers[q.id] === option.label && !custom[q.id] ? 'selected' : ''}`}>
          <input type="radio" name={`question-${interaction.id}-${q.id}`} checked={answers[q.id] === option.label && !custom[q.id]} onChange={() => choose(q.id, option.label)} />
          <span className="option-key">{String.fromCharCode(65 + index)}</span><span>{option.label}{option.description && <small>{option.description}</small>}</span>
        </label>)}
        {q.options?.length ? <label className={`interaction-option ${custom[q.id] ? 'selected' : ''}`}><input type="radio" name={`question-${interaction.id}-${q.id}`} checked={!!custom[q.id]} onChange={() => choose(q.id, '', true)} /><span className="option-key">{String.fromCharCode(65 + q.options.length)}</span>{custom[q.id] ? <input autoFocus aria-label={`Other answer for ${q.question}`} type={q.isSecret ? 'password' : 'text'} placeholder="Other…" value={answers[q.id] ?? ''} onChange={event => choose(q.id, event.target.value, true)} /> : <span>Other…</span>}</label>
          : <input className="interaction-input" aria-label={q.question} type={q.isSecret ? 'password' : 'text'} placeholder="Type your answer…" value={answers[q.id] ?? ''} onChange={event => choose(q.id, event.target.value, true)} />}
      </fieldset>)}
      <div className="interaction-actions"><button disabled={responding} onClick={() => onRespond({ answers: {} })}>Skip</button><button className="interaction-primary" disabled={responding || !Object.keys(populated).length} onClick={() => onRespond({ answers: populated })}>Continue</button></div>
    </> : <>
      <div className="approval-body"><strong>{interaction.kind === 'command' ? 'Run this command?' : 'Allow these file changes?'}</strong>
        {interaction.reason && <p>{interaction.reason}</p>}{interaction.command && <pre>{interaction.command}</pre>}{interaction.cwd && <p>Working directory: <code>{interaction.cwd}</code></p>}{interaction.grantRoot && <p>Requested write access: <code>{interaction.grantRoot}</code></p>}
        {interaction.additionalPermissions != null && <><p>Additional permissions requested:</p><pre>{JSON.stringify(interaction.additionalPermissions, null, 2)}</pre></>}
        {interaction.networkApprovalContext != null && <><p>Network request:</p><pre>{JSON.stringify(interaction.networkApprovalContext, null, 2)}</pre></>}
        <p>Approval may allow this action outside the workspace sandbox.</p>
      </div>
      <div className="interaction-actions">{interaction.decisions?.includes('cancel') && <button disabled={responding} onClick={() => onRespond({decision:'cancel'})}>Stop run</button>}{interaction.decisions?.includes('decline') && <button disabled={responding} onClick={() => onRespond({decision:'decline'})}>Decline</button>}{interaction.decisions?.includes('accept') && <button className="interaction-primary" disabled={responding} onClick={() => onRespond({decision:'accept'})}>Approve</button>}</div>
    </>)}
  </section>;
}
