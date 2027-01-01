import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { knowledgeSourceLabels, type AgentCapability, type AgentModel, type AgentSkill, type ImageAttachment, type KnowledgeSource, type McpServer, type McpConnectionInput } from '../../api/agent';
import { Icon } from '../../components/Icon';
import confluenceIcon from '../../assets/confluence.svg';
import jiraIcon from '../../assets/jira.svg';

interface ComposerProps {
  text: string;
  onTextChange: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  model?: AgentModel;
  models: AgentModel[];
  onModelChange: (id: string) => void;
  homeModelId: string;
  effort: string;
  onEffortChange: (effort: string) => void;
  running: boolean;
  stopping: boolean;
  steering: boolean;
  validating: boolean;
  capabilities?: AgentCapability[];
  knowledgeSources?: KnowledgeSource[];
  selectedSources?: KnowledgeSource[];
  onToggleSource?: (source: KnowledgeSource) => void;
  skills?: AgentSkill[];
  selectedSkills?: string[];
  onSelectSkill?: (name: string) => void;
  onRemoveSkill?: (name: string) => void;
  mcpServers?: McpServer[];
  mcpMessage?: string;
  mcpLoginUrl?: string;
  onMcpOpen?: () => void;
  onMcpLogin?: (name: string) => void;
  onMcpAdd?: (connection: McpConnectionInput) => Promise<boolean>;
  onMcpRemove?: (name: string) => Promise<boolean>;
  onMcpRestore?: (name: string) => void;
  onMcpRefresh?: () => void;
  goal?: boolean;
  onGoalChange?: (goal: boolean) => void;
  images?: ImageAttachment[];
  imageError?: string;
  attaching?: boolean;
  onAttachImages?: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  inline?: boolean;
  onCancel?: () => void;
}

type ContextOption = AgentCapability & { source?: KnowledgeSource };

function effortLabel(effort: string) {
  if (effort === 'xhigh') return 'Extra high';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function Composer({
  knowledgeSources = [], selectedSources = [], onToggleSource,
  text, onTextChange, onSend, onStop, model, models, onModelChange, homeModelId,
  effort, onEffortChange, running, stopping, steering, validating, capabilities = [], skills = [], selectedSkills = [], onSelectSkill, onRemoveSkill, mcpServers = [], mcpMessage, mcpLoginUrl, onMcpOpen, onMcpLogin, onMcpAdd, onMcpRemove, onMcpRestore, onMcpRefresh, goal, onGoalChange, images = [], imageError, attaching, onAttachImages, onRemoveImage, inline = false, onCancel,
}: ComposerProps) {
  const [open, setOpen] = useState(false);
  const [showEfforts, setShowEfforts] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [pickerAbove, setPickerAbove] = useState(false);
  const modelPopoverRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  const sourcesRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextPage, setContextPage] = useState<'main' | 'mcp'>('main');
  const [addingMcp, setAddingMcp] = useState(false);
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpClientId, setMcpClientId] = useState('');
  const [mcpClientSecret, setMcpClientSecret] = useState('');
  const [mcpScopes, setMcpScopes] = useState('');
  const [mcpCallbackUrl, setMcpCallbackUrl] = useState('');
  const [savingMcp, setSavingMcp] = useState(false);
  const [editingMcp, setEditingMcp] = useState(false);
  const [hasMcpSecret, setHasMcpSecret] = useState(false);
  const [removingMcp, setRemovingMcp] = useState<string | null>(null);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [skillMention, setSkillMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [skillIndex, setSkillIndex] = useState(0);
  const matchingSkills = skills.filter(skill => !selectedSkills.includes(skill.name) && skill.name.toLowerCase().includes((skillMention?.query ?? '').toLowerCase()));
  const contextRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [contextAbove, setContextAbove] = useState(false);
  const connectedTools: AgentCapability[] = mcpServers.filter(server => !server.removed && !server.toolsError && server.tools.length > 0 && server.login?.status !== 'pending' && (server.runtimeStatus === 'connected' || server.authStatus === 'oAuth' || server.authStatus === 'bearerToken')).filter(server => !capabilities.some(item => item.label.toLowerCase() === server.name.toLowerCase())).map(server => ({ id: `mcp:${server.name}`, label: server.name, description: 'Connected MCP server', status: `${server.tools.length} ${server.tools.length === 1 ? 'tool' : 'tools'} available` }));
  const sourceOptions = knowledgeSources.map(source => ({
    id: 'source:' + source, label: knowledgeSourceLabels[source], source, status: 'Source',
    description: { jira: 'Find issues', confluence: 'Find pages', documents: 'Search your uploads' }[source],
  }));
  const tools = capabilities.filter(item => item.id !== 'confluence' || !knowledgeSources.includes('confluence'))
    .map(item => item.id === 'jira' && knowledgeSources.includes('jira') ? { ...item, label: 'Jira draft' } : item);
  const matches: ContextOption[] = [...(running ? [] : sourceOptions), ...tools, ...(mention ? connectedTools : [])]
    .filter(item => item.label.toLowerCase().includes((mention?.query ?? '').toLowerCase()));
  const available = (choice: AgentModel) => !homeModelId || (choice.switchableFrom?.includes(homeModelId) ?? choice.id === homeModelId);
  const hasSources = !inline && selectedSources.length > 0;

  useLayoutEffect(() => {
    const prompt = promptRef.current;
    const sources = sourcesRef.current;
    if (!hasSources || !prompt || !sources || !CSS.supports('field-sizing', 'content')) return;
    const placeSources = () => {
      const width = Math.ceil(sources.getBoundingClientRect().width);
      // Keep enough of the first line to type comfortably when the composer narrows.
      prompt.dataset.inlineSources = String(prompt.clientWidth - width >= 142);
      prompt.style.setProperty('--source-indent', `${width + 8}px`);
    };
    placeSources();
    const observer = new ResizeObserver(placeSources);
    observer.observe(prompt);
    observer.observe(sources);
    return () => {
      observer.disconnect();
      delete prompt.dataset.inlineSources;
      prompt.style.removeProperty('--source-indent');
    };
  }, [hasSources]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!pickerRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setShowEfforts(false);
      }
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (showEfforts) {
        setShowEfforts(false);
        requestAnimationFrame(() => pickerRef.current?.querySelector<HTMLButtonElement>('[data-thinking]')?.focus());
      } else {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open, showEfforts]);

  useEffect(() => {
    if (running) { setOpen(false); setShowEfforts(false); }
  }, [running]);

  useLayoutEffect(() => {
    if (!open) return;
    function updatePlacement() {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const popover = modelPopoverRef.current?.getBoundingClientRect();
      if (!trigger || !popover) return;
      const below = window.innerHeight - trigger.bottom - 6;
      setPickerAbove(below < popover.height && trigger.top > below);
    }
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    return () => window.removeEventListener('resize', updatePlacement);
  }, [open, modelQuery]);

  useLayoutEffect(() => {
    if (!contextOpen && !mention && !skillMention) return;
    function updatePlacement() {
      const composer = composerRef.current?.getBoundingClientRect();
      const menu = contextMenuRef.current?.getBoundingClientRect();
      if (!composer || !menu) return;
      const below = window.innerHeight - composer.bottom - 8;
      const above = composer.top - 8;
      setContextAbove(below < menu.height && above > below);
    }
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    return () => window.removeEventListener('resize', updatePlacement);
  }, [contextOpen, mention, skillMention, matches.length, matchingSkills.length]);

  useEffect(() => {
    if (!contextOpen && !mention && !skillMention) return;
    function dismiss(event: PointerEvent) {
      if (!contextRef.current?.contains(event.target as Node) && !(event.target as Element)?.closest?.('[data-mcp-dialog]') && event.target !== textRef.current) {
        setContextOpen(false);
        setMention(null);
        setSkillMention(null);
      }
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setContextOpen(false);
      setMention(null);
      setSkillMention(null);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [contextOpen, mention, skillMention]);

  function selectSkill(skill: AgentSkill) {
    if (!skillMention) return;
    onTextChange(text.slice(0, skillMention.start) + text.slice(skillMention.end));
    onSelectSkill?.(skill.name);
    setSkillMention(null);
    requestAnimationFrame(() => textRef.current?.focus());
  }

  function selectCapability(capability: ContextOption) {
    const start = mention?.start ?? textRef.current?.selectionStart ?? text.length;
    const end = mention?.end ?? textRef.current?.selectionEnd ?? start;
    let caret = start;
    if (capability.source) {
      onToggleSource?.(capability.source);
      if (mention) onTextChange(text.slice(0, start) + text.slice(end));
    } else {
      const label = capability.id === 'jira' ? 'Jira' : capability.label;
      const insertion = `${start > 0 && !/\s/.test(text[start - 1]) ? ' ' : ''}@${label} `;
      onTextChange(text.slice(0, start) + insertion + text.slice(end));
      caret += insertion.length;
    }
    setContextOpen(false);
    setMention(null);
    requestAnimationFrame(() => {
      textRef.current?.focus();
      textRef.current?.setSelectionRange(caret, caret);
    });
  }

  useEffect(() => {
    if (!inline || !textRef.current) return;
    textRef.current.style.height = 'auto';
    textRef.current.style.height = `${Math.min(textRef.current.scrollHeight, 220)}px`;
  }, [inline, text]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const lastSource = selectedSources.at(-1);
    if (!inline && !running && lastSource && event.key === 'Backspace' && !event.nativeEvent.isComposing
      && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0) {
      event.preventDefault();
      onToggleSource?.(lastSource);
      return;
    }
    if (skillMention && event.key === 'Escape') { event.preventDefault(); setSkillMention(null); return; }
    if (skillMention && matchingSkills.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault(); setSkillIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + matchingSkills.length) % matchingSkills.length); return;
    }
    if (skillMention && matchingSkills.length && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault(); selectSkill(matchingSkills[Math.min(skillIndex, matchingSkills.length - 1)]); return;
    }
    if (mention && event.key === 'Escape') { event.preventDefault(); setMention(null); return; }
    if (mention && matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault(); setMentionIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length); return;
    }
    if (mention && matches.length && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      selectCapability(matches[Math.min(mentionIndex, matches.length - 1)]);
      return;
    }
    if (event.key === 'Escape' && inline && !running) { event.preventDefault(); onCancel?.(); return; }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (model && (text.trim() || (!running && images.length)) && !steering && !stopping && !validating && !attaching) onSend();
    }
  }

  return (
    <div ref={composerRef} className={`composer ${inline ? 'inline-composer' : ''}`}>
      {!inline && (selectedSkills.length > 0 || goal) && <div className="composer-skills">
        {goal && <span className="composer-skill">Goal<button type="button" aria-label="Remove goal" onClick={() => onGoalChange?.(false)}>×</button></span>}
        {selectedSkills.map(name => <span key={name} className="composer-skill">{name}<button type="button" aria-label={`Remove skill ${name}`} onClick={() => onRemoveSkill?.(name)}>×</button></span>)}
      </div>}
      {!inline && images.length > 0 && <div className="composer-images">{images.map((image, index) => <div className="composer-image" key={`${image.name}-${index}`}>
        <img src={image.url} alt={image.name} /><button type="button" aria-label={`Remove ${image.name}`} onClick={() => onRemoveImage?.(index)}>×</button>
      </div>)}</div>}
      <div className={hasSources ? 'composer-prompt-scroll' : undefined}>
        <div ref={promptRef} className={hasSources ? 'composer-prompt' : undefined}>
          {hasSources && <div ref={sourcesRef} className="composer-source-list" role="group" aria-label="Selected sources">
            {selectedSources.map(source => <span key={source} className="composer-source">
              <SourceIcon source={source} />
              <span>{knowledgeSourceLabels[source]}</span>
              <button type="button" className="composer-source-remove" aria-label={`Remove ${knowledgeSourceLabels[source]} source`} disabled={running} onClick={() => {
                onToggleSource?.(source);
                textRef.current?.focus();
              }}>×</button>
            </span>)}
          </div>}
          <textarea
            ref={textRef}
            id={inline ? undefined : 'prompt'}
            data-tour={inline ? undefined : 'message'}
            aria-label={inline ? 'Edit message' : 'Message Agrippa'}
            autoFocus={inline}
            rows={inline ? 1 : undefined}
            placeholder={running ? 'Send guidance to the agent…' : hasSources ? 'Add a message…' : 'Ask, plan, or build anything…'}
            maxLength={8000}
            disabled={validating || (inline && running)}
            value={text}
            onChange={event => {
              const value = event.target.value;
              const end = event.target.selectionStart;
              const match = !inline && value.slice(0, end).match(/(?:^|\s)@([\w.-]*)$/);
              const slash = !inline && value.slice(0, end).match(/(?:^|\s)\/([\w-]*)$/);
              if (match && !mention) onMcpOpen?.();
              setMention(match ? { start: end - match[1].length - 1, end, query: match[1] } : null);
              setMentionIndex(0);
              setSkillMention(slash ? { start: end - slash[1].length - 1, end, query: slash[1] } : null);
              setSkillIndex(0);
              setContextOpen(false);
              onTextChange(value);
            }}
            onKeyDown={handleKeyDown}
            onPaste={event => {
              if (inline || running) return;
              const files = Array.from(event.clipboardData.items).filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file);
              if (files.length) {
                if (!event.clipboardData.getData('text/plain')) event.preventDefault();
                onAttachImages?.(files);
              }
            }}
          />
        </div>
      </div>
      {!inline && imageError && <p className="composer-image-error" role="alert">{imageError}</p>}
      <div className="controls">
        {!inline && <div className="context-picker" ref={contextRef}>
          <button type="button" className="circle" data-tour="context" aria-label="Add context and tools" aria-expanded={contextOpen || !!mention} onClick={() => { setMention(null); setSkillMention(null); setContextPage('main'); setContextOpen(!contextOpen); }}><Icon name="plus" /></button>
          {(contextOpen || mention) && <div ref={contextMenuRef} className={`context-menu${contextAbove ? ' context-menu-above' : ''}`} role="listbox" aria-label="Context and tools">
            {contextPage === 'mcp' && !mention ? <>
              <div className="mcp-header"><button type="button" onClick={() => setContextPage('main')}>← <span>Connections</span></button><button type="button" disabled={running} onClick={onMcpRefresh}>Refresh</button></div>
              {mcpServers.map(server => <div key={server.name}><div className="mcp-row"><span>{server.name}</span><small>{server.removed ? 'Removed' : server.login?.status === 'pending' ? 'Signing in' : server.runtimeStatus === 'connected' || server.authStatus === 'oAuth' ? 'Connected' : server.authStatus === 'notLoggedIn' || server.runtimeStatus === 'authenticationRequired' ? 'Needs authentication' : server.runtimeStatus || server.authStatus}</small>
                {server.removed ? <button type="button" disabled={running} onClick={() => onMcpRestore?.(server.name)}>Restore</button> : removingMcp === server.name ? <><button type="button" onClick={() => setRemovingMcp(null)}>Cancel</button><button type="button" disabled={running} onClick={() => { void onMcpRemove?.(server.name).then(ok => { if (ok) setRemovingMcp(null); }); }}>Confirm remove</button></> : <>
                  {server.authStatus !== 'unsupported' && server.authStatus !== 'bearerToken' && <button type="button" disabled={server.login?.status === 'pending'} onClick={() => onMcpLogin?.(server.name)}>{server.runtimeStatus === 'connected' || server.authStatus === 'oAuth' ? 'Reconnect' : 'Sign in'}</button>}
                  {server.managed && <button type="button" disabled={running} onClick={() => { setEditingMcp(true); setMcpName(server.name); setMcpUrl(server.url || ''); setMcpClientId(server.clientId || ''); setMcpClientSecret(''); setMcpScopes((server.scopes || []).join(' ')); setMcpCallbackUrl(server.callbackUrl || ''); setHasMcpSecret(!!server.hasClientSecret); setAddingMcp(true); }}>Edit</button>}
                  <button type="button" disabled={running} aria-label={`Remove ${server.name}`} onClick={() => setRemovingMcp(server.name)}>Remove</button>
                </>}</div>{server.tools.length > 0 && !server.removed && <details className="mcp-tools"><summary>{server.tools.length} {server.tools.length === 1 ? 'tool' : 'tools'} available</summary><ul>{server.tools.map(tool => <li key={tool}>{tool}</li>)}</ul></details>}{server.toolsError && <div className="mcp-tools-error">Could not load tools</div>}</div>)}
              {!mcpServers.length && <div className="context-empty">{mcpMessage || 'No MCP servers configured'}</div>}
              {mcpServers.length > 0 && mcpMessage && <div className="context-empty">{mcpMessage}</div>}
              {mcpLoginUrl && <a className="mcp-signin-link" href={mcpLoginUrl} target="_blank" rel="noopener noreferrer">Continue sign in ↗</a>}
              <button type="button" onClick={() => { setEditingMcp(false); setMcpName(''); setMcpUrl(''); setMcpClientId(''); setMcpClientSecret(''); setMcpScopes(''); setMcpCallbackUrl(''); setHasMcpSecret(false); setAddingMcp(true); }}>＋ <span>Add MCP server</span></button>
              {addingMcp && createPortal(<div data-mcp-dialog className="mcp-dialog-backdrop" onClick={event => { if (event.target === event.currentTarget && !savingMcp) { setAddingMcp(false); setMcpClientSecret(''); } }}>
                <div className="mcp-dialog" role="dialog" aria-modal="true" aria-labelledby="mcp-dialog-title">
                  <div className="mcp-dialog-heading"><h2 id="mcp-dialog-title">{editingMcp ? 'Edit MCP server' : 'Add MCP server'}</h2><button type="button" aria-label="Close" onClick={() => { setAddingMcp(false); setMcpClientSecret(''); }}>×</button></div>
                  <p>{editingMcp ? 'Saving changes disconnects the server. Sign in again to reconnect.' : 'Connect a server to use its tools across chats.'}</p>
                  <h3>Connection</h3>
                  <label>Name<input aria-label="Connection name" placeholder="github" disabled={editingMcp} autoComplete="off" value={mcpName} onChange={event => setMcpName(event.target.value)} /></label>
                  <label>URL<input aria-label="MCP server URL" placeholder="https://mcp.example.com/mcp" autoComplete="off" value={mcpUrl} onChange={event => setMcpUrl(event.target.value)} /></label>
                  <h3>Authentication</h3>
                  <label>OAuth client ID<input autoComplete="off" value={mcpClientId} onChange={event => setMcpClientId(event.target.value)} /><small>Optional. For servers that require a registered client.</small></label>
                  <label>OAuth client secret<input type="password" autoComplete="new-password" placeholder={hasMcpSecret ? 'Stored — leave blank to keep' : ''} value={mcpClientSecret} onChange={event => setMcpClientSecret(event.target.value)} /><small>Stored privately on this computer.</small></label>
                  <label>OAuth scopes<input autoComplete="off" value={mcpScopes} onChange={event => setMcpScopes(event.target.value)} /><small>Optional. Separate scopes with spaces.</small></label>
                  <label>OAuth callback URL<input autoComplete="off" placeholder="http://127.0.0.1/callback" value={mcpCallbackUrl} onChange={event => setMcpCallbackUrl(event.target.value)} /><small>Optional. Use the loopback callback registered with your OAuth app.</small></label>
                  {mcpMessage && <div className="mcp-form-message" role="status">{mcpMessage}</div>}
                  <div className="mcp-dialog-actions"><button type="button" disabled={savingMcp} onClick={() => { setAddingMcp(false); setMcpClientSecret(''); }}>Cancel</button><button type="button" disabled={!mcpName.trim() || !mcpUrl.trim() || (!!mcpClientSecret && !mcpClientId.trim()) || running || savingMcp} onClick={() => { setSavingMcp(true); void onMcpAdd?.({ name: mcpName.trim(), url: mcpUrl.trim(), clientId: mcpClientId.trim(), clientSecret: mcpClientSecret, scopes: mcpScopes.trim(), callbackUrl: mcpCallbackUrl.trim(), editing: editingMcp }).then(ok => { if (ok) { setAddingMcp(false); setMcpName(''); setMcpUrl(''); setMcpClientId(''); setMcpClientSecret(''); setMcpScopes(''); setMcpCallbackUrl(''); } }).finally(() => setSavingMcp(false)); }}>{editingMcp ? 'Save changes' : 'Add server'}</button></div>
                </div>
              </div>, document.body)}
            </> : <>
            {!mention && <button type="button" role="option" aria-selected="false" disabled={running || attaching} onClick={() => { setContextOpen(false); fileRef.current?.click(); }}><Icon name="paperclip" /><span>Attach</span></button>}
            {!mention && onGoalChange && <button type="button" role="option" aria-selected={!!goal} disabled={running} onClick={() => { onGoalChange?.(!goal); setContextOpen(false); }}><span>◎</span><span>Goal</span><small>Keep working toward an objective</small></button>}
            {matches.map((capability, index) => <div key={capability.id}>
              {!mention && (index === 0 || (matches[index - 1].source && !capability.source)) && <div className="context-heading">{capability.source ? 'Sources' : 'Tools'}</div>}
              <button type="button" role="option" aria-selected={capability.source ? selectedSources.includes(capability.source) : !!mention && index === mentionIndex} data-highlighted={!!mention && index === mentionIndex ? true : undefined} onMouseEnter={() => setMentionIndex(index)} onClick={() => selectCapability(capability)} title={capability.description}>
              {capability.source && <SourceIcon source={capability.source} />}
              {capability.id === 'jira' && <img className="context-icon" src={jiraIcon} alt="" />}
              {capability.id.startsWith('mcp:') && <span className="context-icon mcp-mention-icon" aria-hidden="true">◇</span>}
              <span>{capability.label}</span>
              {capability.source && <small>{selectedSources.includes(capability.source) ? '✓' : mention ? 'Source' : capability.description}</small>}
              {capability.id === 'jira' && <small>Drafts available</small>}
              {capability.id.startsWith('mcp:') && <small>MCP · {capability.status}</small>}
            </button></div>)}
            {mention && !matches.length && <div className="context-empty">No matching sources or tools</div>}
            {!mention && onMcpOpen && <button type="button" role="option" aria-selected="false" onClick={() => { setContextPage('mcp'); onMcpOpen?.(); }}><span>◇</span><span>MCP</span><small>›</small></button>}
            </>}
          </div>}
          {skillMention && <div ref={contextMenuRef} className={`context-menu${contextAbove ? ' context-menu-above' : ''}`} role="listbox" aria-label="Available skills">
            {matchingSkills.map((skill, index) => <button type="button" role="option" aria-selected={index === Math.min(skillIndex, matchingSkills.length - 1)} key={skill.name} onMouseEnter={() => setSkillIndex(index)} onClick={() => selectSkill(skill)} title={skill.description}><span>◇</span><span>{skill.name}</span></button>)}
            {!matchingSkills.length && <div className="context-empty">No matching skills</div>}
          </div>}
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={event => { if (event.target.files?.length) onAttachImages?.(Array.from(event.target.files)); event.target.value = ''; }} />
        </div>}
        <div className="controls-right">
          {model && (
            <div className="model-picker" ref={pickerRef}>
              <button
                ref={triggerRef}
                className="model picker-trigger"
                aria-label="Model and thinking level"
                aria-expanded={open}
                aria-haspopup="dialog"
                disabled={running}
                onClick={() => { setOpen(!open); setShowEfforts(false); setModelQuery(''); }}
              >
                {model.label}{(effort || model.defaultEffort) && <span className="model-effort">{effortLabel(effort || model.defaultEffort || '')}</span>}<Icon name="chev" />
              </button>
              {open && (
                <div ref={modelPopoverRef} className={`picker-popover${pickerAbove ? ' picker-popover-above' : ''}`} role="dialog" aria-label="Model and thinking level">
                  <div className="picker-search"><Icon name="search" /><input autoFocus aria-label="Search models" placeholder="Search models" value={modelQuery} onChange={event => { setModelQuery(event.target.value); setShowEfforts(false); }} /></div>
                  <div className="picker-models" role="group" aria-label="Available models">
                    {models.filter(choice => `${choice.label} ${choice.provider}`.toLowerCase().includes(modelQuery.toLowerCase())).map(choice => (
                      <div className={`picker-model-row${choice.id === model.id ? ' selected' : ''}`} key={choice.id}>
                        <button className="picker-model-choice" disabled={!available(choice)} aria-pressed={choice.id === model.id} onClick={() => { onModelChange(choice.id); setShowEfforts(false); }}>
                          {choice.label}{choice.id === model.id && (effort || choice.defaultEffort) && <span className="model-effort">{effortLabel(effort || choice.defaultEffort || '')}</span>}
                        </button>
                        {choice.id === model.id && choice.efforts.length > 0 && <button data-thinking className="picker-edit" aria-label="Edit thinking level" aria-expanded={showEfforts} onClick={() => setShowEfforts(!showEfforts)}>Edit</button>}

                      </div>
                    ))}
                    {!models.some(choice => `${choice.label} ${choice.provider}`.toLowerCase().includes(modelQuery.toLowerCase())) && <p className="picker-note">No matching models</p>}
                  </div>
{showEfforts && <div className="picker-efforts" role="group" aria-label="Thinking level">
                          <div className="picker-efforts-heading">Effort</div>
                          <button className="picker-effort" aria-pressed={!effort} onClick={() => { onEffortChange(''); setOpen(false); }}>Default <span>{!effort ? '✓' : ''}</span></button>
                          {model.efforts.map(value => <button key={value} className="picker-effort" aria-pressed={effort === value} onClick={() => { onEffortChange(value); setOpen(false); }}>{effortLabel(value)}<span>{effort === value ? '✓' : ''}</span></button>)}
                        </div>}
                  {homeModelId && models.some(choice => !available(choice)) && <p className="picker-note">Some models require a new chat.</p>}
                </div>
              )}
            </div>
          )}
          {inline ? <button className="send" aria-label="Send edited message" disabled={!model || !text.trim() || validating || running} onClick={onSend}><Icon name="arrow" /></button> : running ? (
            <>
              {text.trim() && <button className="send" aria-label="Send guidance" disabled={steering || stopping} onClick={onSend}><Icon name="arrow" /></button>}
              <button className="send stop-run" aria-label="Stop run" disabled={stopping} onClick={onStop}>■</button>
            </>
          ) : (
            <button className="send" aria-label="Send message" disabled={!model || (!text.trim() && !images.length) || validating || attaching} onClick={onSend}>
              <Icon name="arrow" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SourceIcon({ source }: { source: KnowledgeSource }) {
  return <span className="context-icon">{source === 'documents'
    ? <Icon name="file" />
    : <img src={source === 'jira' ? jiraIcon : confluenceIcon} alt="" />}</span>;
}
