const paths: Record<string, string> = {plus:'<path d="M12 5v14M5 12h14"/>',panel:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',search:'<circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/>',chat:'<path d="M4 5h16l-6.5 7v6l-3 2v-8z"/>',ticket:'<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M12 5v14"/>',book:'<path d="M4 5a3 3 0 0 1 3-2h12v16H7a3 3 0 0 0-3 2zM4 5v16M8 7h7"/>',plan:'<path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/>',settings:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M17 14v6m-3-3h6"/>',code:'<path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',cloud:'<path d="M6 18h12a3 3 0 0 0 .3-6 6 6 0 0 0-11.5-1A3.5 3.5 0 0 0 6 18z"/>',chev:'<path d="m7 10 5 5 5-5"/>',arrow:'<path d="M12 19V5M6 11l6-6 6 6"/>',bug:'<path d="M8 9h8v6a4 4 0 0 1-8 0zM9 9V7a3 3 0 0 1 6 0v2M4 11h4M16 11h4M5 16h3M16 16h3"/>'};

paths.file = '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>';
paths.paperclip = '<path d="m8 13 6.5-6.5a2.1 2.1 0 0 1 3 3l-8 8a4 4 0 0 1-5.7-5.7l8-8a6 6 0 0 1 8.5 8.5l-8 8"/>';
paths.help = '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2.9-1.2 1.8m0 3h.01"/>';

export function Icon({ name }: { name: string }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: paths[name] ?? '' }} />;
}
