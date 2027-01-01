import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Icon } from '../../components/Icon';
import { FeatureGuide } from './FeatureGuide';
import { knowledgeGuide, sprintGuide, ticketGuide, type GuideItem } from './featureGuides';
import './workspace-tour.css';

const tourPreference = 'agrippa.workspaceTour.v1';

type TourStep = {
  path: string;
  target: string;
  title: string;
  description: string;
  guide?: GuideItem[];
};

function tourSteps(hosted: boolean, codingAvailable: boolean): TourStep[] {
  return [
    {
      path: '/', target: 'message', title: 'Chat with Codex',
      description: 'Ask a question or describe what you want to build. You can send more guidance while Codex is working.',
    },
    {
      path: '/', target: 'context', title: 'Add context',
      description: 'Use + to attach an image or choose a source. Codex can also use connected tools when it needs them.',
    },
    {
      path: '/tickets', target: 'tickets', title: 'Find your Jira work',
      description: hosted
        ? 'My tickets shows assigned work. Jira drafts are new issues from chat. Proposals are existing issues you import for review.'
        : 'Use Jira drafts to review new issues drafted in chat. Use Proposals to review existing issues you imported.',
      guide: ticketGuide(hosted, codingAvailable),
    },
    {
      path: '/knowledge', target: 'knowledge', title: 'Find sources and requirements',
      description: 'In Sources, connect services or upload documents for chat. In Requirements, extract and review candidates with citations.',
      guide: knowledgeGuide(hosted),
    },
    ...(hosted ? [{
      path: '/changes', target: 'changes', title: 'Review proposed changes',
      description: 'Open a proposal to see exactly what would change in Jira, Jama, or GitHub before you approve it.',
    }] : []),
    {
      path: '/planning', target: 'planning', title: 'Plan a sprint',
      description: 'Set dates, issues, and team availability. Add dependencies, then generate a schedule to see what fits in the sprint.',
      guide: sprintGuide(hosted),
    },
  ];
}

export function WorkspaceTour({ hosted, codingAvailable, ready, firstVisit }: {
  hosted: boolean;
  codingAvailable: boolean;
  ready: boolean;
  firstVisit: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const address = location.pathname + location.search + location.hash;
  const [tour, setTour] = useState<{ index: number; origin: string } | null>(null);
  const checked = useRef(false);

  useEffect(() => {
    if (!ready || checked.current) return;
    checked.current = true;
    if (!firstVisit || address !== '/') return;
    try {
      if (localStorage.getItem(tourPreference)) return;
      localStorage.setItem(tourPreference, 'seen');
    } catch { return; }
    setTour({ index: 0, origin: address });
  }, [ready, firstVisit, address]);

  const steps = tourSteps(hosted, codingAvailable);
  const step = tour && steps[tour.index];

  function start() {
    try { localStorage.setItem(tourPreference, 'seen'); } catch { /* Manual replay also works without storage. */ }
    setTour({ index: 0, origin: address });
    if (address !== '/') void navigate('/', { replace: true });
  }

  function move(index: number) {
    if (!tour) return;
    const next = steps[index];
    if (!next) {
      finish();
      return;
    }
    setTour({ ...tour, index });
    if (address !== next.path) void navigate(next.path, { replace: true });
  }

  function finish() {
    setTour(null);
    if (tour && address !== tour.origin) void navigate(tour.origin, { replace: true });
  }

  return <>
    <button type="button" className="iconbtn" aria-label="Workspace tour" title="Workspace tour" onClick={start}>
      <Icon name="help" />
    </button>
    {tour && step && <TourTip step={step} index={tour.index} total={steps.length} pathname={location.pathname}
      onBack={() => move(tour.index - 1)} onNext={() => move(tour.index + 1)} onClose={finish} />}
  </>;
}

type TourPosition = {
  left: number;
  top: number;
  spotlight: { left: number; top: number; width: number; height: number };
};

function TourTip({ step, index, total, pathname, onBack, onNext, onClose }: {
  step: TourStep;
  index: number;
  total: number;
  pathname: string;
  onBack: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [position, setPosition] = useState<TourPosition | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const anchor = pathname === step.path ? document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`) : null;
    titleRef.current?.focus({ preventScroll: true });
    if (!dialog || !anchor) {
      setPosition(null);
      return;
    }

    anchor.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const gap = 14;
    const margin = 12;
    const padding = 5;
    const measure = () => {
      const rect = anchor.getBoundingClientRect();
      const card = dialog.getBoundingClientRect();
      const maxLeft = window.innerWidth - card.width - margin;
      const maxTop = window.innerHeight - card.height - margin;
      const below = rect.bottom + gap;
      const above = rect.top - gap - card.height;
      const top = below <= maxTop || above < margin ? below : above;
      setPosition({
        left: Math.max(margin, Math.min(maxLeft, rect.left + (rect.width - card.width) / 2)),
        top: Math.max(margin, Math.min(maxTop, top)),
        spotlight: { left: rect.left - padding, top: rect.top - padding, width: rect.width + padding * 2, height: rect.height + padding * 2 },
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dialog);
    observer.observe(anchor.closest('.domain-view, .composer') ?? anchor);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [step.path, step.target, pathname]);

  return <dialog className={position ? 'tour-dialog tour-positioned' : 'tour-dialog'} ref={dialogRef}
    aria-labelledby="tour-title" aria-describedby="tour-progress tour-description"
    style={position ? { left: position.left, top: position.top } : undefined}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    {position && <div className="tour-spotlight" aria-hidden="true" style={position.spotlight} />}
    <div className="tour-card">
      <p className="tour-progress" id="tour-progress">Step {index + 1} of {total}</p>
      <h2 id="tour-title" ref={titleRef} tabIndex={-1}>{step.title}</h2>
      <p className="tour-description" id="tour-description">{step.description}</p>
      {step.guide && <FeatureGuide key={step.target} items={step.guide} />}
      <div className="tour-actions">
        <button type="button" className="tour-skip" onClick={onClose}>Skip tour</button>
        {index > 0 && <button type="button" className="tour-back" onClick={onBack}>Back</button>}
        <button type="button" className="tour-next" onClick={onNext}>{index === total - 1 ? 'Done' : 'Next'}</button>
      </div>
    </div>
  </dialog>;
}
