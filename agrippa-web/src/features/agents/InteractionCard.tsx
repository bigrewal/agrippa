import { useState } from 'react';
import type { AgentInteraction, InteractionResponse } from '../../api/agent';

export function InteractionCard({ interaction, responding, onRespond }: { interaction: AgentInteraction; responding: boolean; onRespond: (response: InteractionResponse) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [selections, setSelections] = useState<Record<string, string[]>>({});
  const [jsonText, setJsonText] = useState('{}');
  const [custom, setCustom] = useState<Record<string, boolean>>({});
  const [minimized, setMinimized] = useState(false);
  const question = interaction.kind === 'question';
  const elicitation = interaction.kind === 'elicitation' ? interaction.elicitation : undefined;
  const populated = Object.fromEntries(Object.entries(answers).filter(([, value]) => value.trim()));
  let jsonContent: Record<string, unknown> | undefined;
  if (elicitation?.mode === 'json') { try { const value: unknown = JSON.parse(jsonText); if (value && typeof value === 'object' && !Array.isArray(value)) jsonContent = value as Record<string, unknown>; } catch { /* Wait for valid JSON. */ } }
  function choose(id: string, value: string, other = false) {
    setCustom(previous => ({ ...previous, [id]: other }));
    setAnswers(previous => ({ ...previous, [id]: value }));
  }
  return <section className="interaction-card" aria-label={question ? 'Agent question' : elicitation ? 'MCP request' : 'Approval request'}>
    <div className="interaction-heading"><span>{interaction.source ? `${interaction.source} · ` : ''}{question ? 'Question' : elicitation ? `${elicitation.serverName} request` : 'Approval required'}</span><button aria-label={minimized ? 'Expand request' : 'Minimize request'} onClick={() => setMinimized(!minimized)}>{minimized ? '+' : '−'}</button></div>
    {!minimized && (elicitation ? <>
      <div className="approval-body"><p>{elicitation.message}</p>
        {elicitation.mode === 'url' && elicitation.url && <a href={elicitation.url} target="_blank" rel="noopener noreferrer">Open request ↗</a>}
        {elicitation.mode === 'json' && <><p>Enter the requested response as JSON.</p><details><summary>Requested fields</summary><pre>{JSON.stringify(elicitation.schema, null, 2)}</pre></details><textarea aria-label="MCP response JSON" className="interaction-input" rows={5} value={jsonText} onChange={event => setJsonText(event.target.value)} spellCheck={false} /></>}
        {elicitation.mode === 'form' && Object.entries(elicitation.schema?.properties ?? {}).map(([key, field]) => <fieldset className="interaction-question" key={key}><legend>{field.title || key}{elicitation.schema?.required?.includes(key) ? ' *' : ''}</legend>{field.description && <small>{field.description}</small>}
          {field.type === 'array' ? field.choices?.map(option => <label className="interaction-option interaction-multi" key={option.value}><input type="checkbox" checked={selections[key]?.includes(option.value) ?? false} onChange={event => setSelections(previous => ({ ...previous, [key]: event.target.checked ? [...(previous[key] ?? []), option.value] : (previous[key] ?? []).filter(value => value !== option.value) }))} /><span>{option.label}</span></label>)
          : field.type === 'boolean' || field.choices ? <select aria-label={field.title || key} className="interaction-input" value={answers[key] ?? ''} onChange={event => choose(key, event.target.value)}><option value="">Choose…</option>{(field.type === 'boolean' ? [{value:'true',label:'True'}, {value:'false',label:'False'}] : field.choices ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : <input aria-label={field.title || key} className="interaction-input" type={field.format === 'password' ? 'password' : field.type === 'number' || field.type === 'integer' ? 'number' : 'text'} value={answers[key] ?? ''} onChange={event => choose(key, event.target.value)} />}
        </fieldset>)}
      </div>
      <div className="interaction-actions"><button disabled={responding} onClick={() => onRespond({action:'cancel'})}>Cancel</button><button disabled={responding} onClick={() => onRespond({action:'decline'})}>Decline</button><button className="interaction-primary" disabled={responding || (elicitation.mode === 'json' ? !jsonContent : !!elicitation.schema?.required?.some(key => elicitation.schema?.properties[key]?.type === 'array' ? !Object.hasOwn(selections, key) : !answers[key]?.trim()))} onClick={() => onRespond({action:'accept',content:elicitation.mode === 'json' ? jsonContent : {...populated,...selections}})}>Continue</button></div>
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
      <div className="approval-body"><strong>{interaction.kind === 'command' ? 'Run this command?' : interaction.kind === 'permissions' ? 'Allow these additional permissions?' : 'Allow these file changes?'}</strong>
        {interaction.reason && <p>{interaction.reason}</p>}{interaction.command && <pre>{interaction.command}</pre>}{interaction.cwd && <p>Working directory: <code>{interaction.cwd}</code></p>}{interaction.grantRoot && <p>Requested write access: <code>{interaction.grantRoot}</code></p>}
        {interaction.additionalPermissions != null && <><p>Additional permissions requested:</p><pre>{JSON.stringify(interaction.additionalPermissions, null, 2)}</pre></>}
        {interaction.networkApprovalContext != null && <><p>Network request:</p><pre>{JSON.stringify(interaction.networkApprovalContext, null, 2)}</pre></>}
        {interaction.decisionDetails?.map(option => <details key={option.id}><summary>{option.label}</summary><pre>{JSON.stringify(option.details, null, 2)}</pre></details>)}
        <p>Approval may allow this action outside the workspace sandbox.</p>
      </div>
      <div className="interaction-actions">{interaction.decisions?.includes('cancel') && <button disabled={responding} onClick={() => onRespond({decision:'cancel'})}>Stop run</button>}{interaction.decisions?.includes('decline') && <button disabled={responding} onClick={() => onRespond({decision:'decline'})}>Decline</button>}{interaction.decisionDetails?.map(option => <button key={option.id} disabled={responding} onClick={() => onRespond({decision:option.id})}>{option.label}</button>)}{interaction.decisions?.includes('acceptForSession') && <button disabled={responding} onClick={() => onRespond({decision:'acceptForSession'})}>Approve for session</button>}{interaction.decisions?.includes('accept') && <button className="interaction-primary" disabled={responding} onClick={() => onRespond({decision:'accept'})}>Approve</button>}</div>
    </>)}
  </section>;
}
