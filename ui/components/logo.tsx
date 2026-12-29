// The same asterisk as build/icon.svg and assets/tray.svg.
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth="6.4" strokeLinecap="round" aria-hidden="true" className={className}>
      {[0, 120, 180, 240, 300].map((angle) => <path key={angle} d="M18 18V4.5" transform={`rotate(${angle} 18 18)`} />)}
      <path d="M18 8.6V4.5" transform="rotate(60 18 18)" stroke="#7a3cff" />
    </svg>
  );
}
