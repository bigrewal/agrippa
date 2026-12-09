import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentModel } from '../../api/agent';
import { Icon } from '../../components/Icon';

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
}

function effortLabel(effort: string) {
  if (effort === 'xhigh') return 'Extra high';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function Composer({
  text, onTextChange, onSend, onStop, model, models, onModelChange, homeModelId,
  effort, onEffortChange, running, stopping, steering,
}: ComposerProps) {
  const [open, setOpen] = useState(false);
  const [showEfforts, setShowEfforts] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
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

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (model && text.trim() && !steering && !stopping) onSend();
    }
  }

  return (
    <div className="composer">
      <textarea
        id="prompt"
        aria-label="Message Agrippa"
        placeholder={running ? 'Send guidance to the agent…' : 'Ask about your repository'}
        maxLength={8000}
        value={text}
        onChange={event => onTextChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="controls">
        <span className="model">Ask</span>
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
                onClick={() => { setOpen(!open); setShowEfforts(false); }}
              >
                <i className="blue-dot" />{model.label}<Icon name="chev" />
              </button>
              {open && (
                <div className="picker-popover" role="dialog" aria-label="Model and thinking level">
                  {showEfforts ? (
                    <>
                      <button className="picker-back" onClick={() => setShowEfforts(false)}>‹ <span>Thinking level</span></button>
                      <div role="group" aria-label="Thinking level">
                        <button className="picker-option" aria-pressed={!effort} onClick={() => { onEffortChange(''); setOpen(false); }}>
                          <span className="picker-check">{!effort ? '✓' : ''}</span>
                          <span>Default<small>{model.defaultEffort ? effortLabel(model.defaultEffort) : 'Model default'}</small></span>
                        </button>
                        {model.efforts.map(value => (
                          <button key={value} className="picker-option" aria-pressed={effort === value} onClick={() => { onEffortChange(value); setOpen(false); }}>
                            <span className="picker-check">{effort === value ? '✓' : ''}</span>
                            <span>{effortLabel(value)}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <div role="group" aria-label="Available models">
                        {models.map(choice => (
                          <button key={choice.id} className="picker-option" disabled={!available(choice)} aria-pressed={choice.id === model.id} onClick={() => { onModelChange(choice.id); setShowEfforts(false); }}>
                            <span className="picker-check">{choice.id === model.id ? '✓' : ''}</span>
                            <span>{choice.label}<small>{choice.provider}</small></span>
                          </button>
                        ))}
                      </div>
                      {homeModelId && models.some(choice => !available(choice)) && <p className="picker-note">Some models require a new chat.</p>}
                      {model.efforts.length > 0 && (
                        <button data-thinking className="picker-thinking" aria-label="Thinking level" onClick={() => setShowEfforts(true)}>
                          <span>Thinking level<small>{effort ? effortLabel(effort) : `Default · ${effortLabel(model.defaultEffort || '')}`}</small></span><span aria-hidden="true">›</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {running ? (
            <>
              {text.trim() && <button className="send" aria-label="Send guidance" disabled={steering || stopping} onClick={onSend}><Icon name="arrow" /></button>}
              <button className="send stop-run" aria-label="Stop run" disabled={stopping} onClick={onStop}>■</button>
            </>
          ) : (
            <button className="send" aria-label="Send message" disabled={!model || !text.trim()} onClick={onSend}>
              <Icon name="arrow" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
