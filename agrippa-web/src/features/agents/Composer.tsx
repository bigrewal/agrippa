import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentCapability, AgentModel, ImageAttachment } from '../../api/agent';
import { Icon } from '../../components/Icon';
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
  images?: ImageAttachment[];
  imageError?: string;
  attaching?: boolean;
  onAttachImages?: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  inline?: boolean;
  onCancel?: () => void;
}

function effortLabel(effort: string) {
  if (effort === 'xhigh') return 'Extra high';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function Composer({
  text, onTextChange, onSend, onStop, model, models, onModelChange, homeModelId,
  effort, onEffortChange, running, stopping, steering, validating, capabilities = [], images = [], imageError, attaching, onAttachImages, onRemoveImage, inline = false, onCancel,
}: ComposerProps) {
  const [open, setOpen] = useState(false);
  const [showEfforts, setShowEfforts] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [pickerAbove, setPickerAbove] = useState(false);
  const modelPopoverRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [contextAbove, setContextAbove] = useState(false);
  const matches = capabilities.filter(item => item.label.toLowerCase().includes((mention?.query ?? '').toLowerCase()));
  const available = (choice: AgentModel) => !homeModelId || (choice.switchableFrom?.includes(homeModelId) ?? choice.id === homeModelId);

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
    if (!contextOpen && !mention) return;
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
  }, [contextOpen, mention, matches.length]);

  useEffect(() => {
    if (!contextOpen && !mention) return;
    function dismiss(event: PointerEvent) {
      if (!contextRef.current?.contains(event.target as Node)) {
        setContextOpen(false);
        setMention(null);
      }
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setContextOpen(false);
      setMention(null);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [contextOpen, mention]);

  function selectCapability(capability: AgentCapability) {
    const start = mention?.start ?? textRef.current?.selectionStart ?? text.length;
    const end = mention?.end ?? textRef.current?.selectionEnd ?? start;
    const insertion = `${start > 0 && !/\s/.test(text[start - 1]) ? ' ' : ''}@${capability.label} `;
    onTextChange(text.slice(0, start) + insertion + text.slice(end));
    setContextOpen(false);
    setMention(null);
    requestAnimationFrame(() => {
      textRef.current?.focus();
      textRef.current?.setSelectionRange(start + insertion.length, start + insertion.length);
    });
  }

  useEffect(() => {
    if (!inline || !textRef.current) return;
    textRef.current.style.height = 'auto';
    textRef.current.style.height = `${Math.min(textRef.current.scrollHeight, 220)}px`;
  }, [inline, text]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mention && event.key === 'Escape') { event.preventDefault(); setMention(null); return; }
    if (mention && matches.length && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      selectCapability(matches[0]);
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
      {!inline && images.length > 0 && <div className="composer-images">{images.map((image, index) => <div className="composer-image" key={`${image.name}-${index}`}>
        <img src={image.url} alt={image.name} /><button type="button" aria-label={`Remove ${image.name}`} onClick={() => onRemoveImage?.(index)}>×</button>
      </div>)}</div>}
      <textarea
        ref={textRef}
        id={inline ? undefined : 'prompt'}
        aria-label={inline ? 'Edit message' : 'Message Agrippa'}
        autoFocus={inline}
        rows={inline ? 1 : undefined}
        placeholder={running ? 'Send guidance to the agent…' : 'Ask, plan, or build anything…'}
        maxLength={8000}
        disabled={validating || (inline && running)}
        value={text}
        onChange={event => {
          const value = event.target.value;
          const end = event.target.selectionStart;
          const match = !inline && value.slice(0, end).match(/(?:^|\s)@([\w-]*)$/);
          setMention(match ? { start: end - match[1].length - 1, end, query: match[1] } : null);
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
      {!inline && imageError && <p className="composer-image-error" role="alert">{imageError}</p>}
      <div className="controls">
        {!inline && <div className="context-picker" ref={contextRef}>
          <button type="button" className="circle" aria-label="Add context and tools" aria-expanded={contextOpen || !!mention} onClick={() => { setMention(null); setContextOpen(!contextOpen); }}><Icon name="plus" /></button>
          {(contextOpen || mention) && <div ref={contextMenuRef} className={`context-menu${contextAbove ? ' context-menu-above' : ''}`} role="listbox" aria-label="Available tools">
            {!mention && <button type="button" role="option" aria-selected="false" disabled={running || attaching} onClick={() => { setContextOpen(false); fileRef.current?.click(); }}><span aria-hidden="true">＋</span><span>Attach images</span></button>}
            <div className="context-heading">Tools</div>
            {matches.map(capability => <button type="button" role="option" aria-selected="false" key={capability.id} onClick={() => selectCapability(capability)} title={`${capability.description} · ${capability.status}`}>
              {capability.id === 'jira' && <img className="context-icon" src={jiraIcon} alt="" />}
              <span>{capability.label}</span>
              {capability.id === 'jira' && <small>Drafts available</small>}
            </button>)}
            {!matches.length && <div className="context-empty">No matching tools</div>}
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
