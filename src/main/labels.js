// Ticket states live in GitHub labels, so any tool can read and follow them.
const BASE = 'factory';
const FOLLOW_UP = 'factory:follow-up';

const STATES = {
  drafting: 'factory:drafting',
  draft: 'factory:draft',
  approved: 'factory:approved',
  working: 'factory:working',
  prOpen: 'factory:pr-open',
  needsHelp: 'factory:needs-help',
  split: 'factory:split',
};

const DEFINITIONS = [
  { name: FOLLOW_UP, color: 'c5c5d2', description: 'Follow-up from a Factory PR review' },
  { name: BASE, color: '7c8cff', description: 'Filed through the factory' },
  { name: STATES.drafting, color: 'c5c5d2', description: 'Being written up from a comment' },
  { name: STATES.draft, color: 'fbca04', description: 'Waiting for approval' },
  { name: STATES.approved, color: '0e8a16', description: 'Ready for any engine to pick up' },
  { name: STATES.working, color: '1d76db', description: 'An engine is working on it' },
  { name: STATES.prOpen, color: '5319e7', description: 'A pull request is open' },
  { name: STATES.needsHelp, color: 'd93f0b', description: 'Needs a person to look' },
  { name: STATES.split, color: 'bfd4f2', description: 'Split into smaller tickets' },
  { name: 'size:small', color: 'c2e0c6', description: 'Quick fix' },
  { name: 'size:medium', color: 'fef2c0', description: 'A normal change' },
  { name: 'size:large', color: 'f9d0c4', description: 'A big change' },
];

function sizeOf(labels) {
  const l = names(labels).find((n) => n.startsWith('size:'));
  return l ? l.slice(5) : null;
}

function withSize(labels, size) {
  const kept = names(labels).filter((n) => !n.startsWith('size:'));
  if (['small', 'medium', 'large'].includes(size)) kept.push(`size:${size}`);
  return kept;
}

const STATE_LABELS = new Set(Object.values(STATES));

const names = (labels) => (labels || []).map((l) => (typeof l === 'string' ? l : l.name));

function stateOf(labels) {
  const set = new Set(names(labels));
  for (const [key, label] of Object.entries(STATES)) if (set.has(label)) return key;
  return 'new';
}

// Swap the state label, keep every other label, and keep `factory`.
function withState(labels, state) {
  const kept = names(labels).filter((n) => !STATE_LABELS.has(n));
  if (!kept.includes(BASE)) kept.unshift(BASE);
  if (state) kept.push(STATES[state]);
  return kept;
}

function engineOf(labels) {
  const l = names(labels).find((n) => n.startsWith('engine:'));
  return l ? l.slice('engine:'.length) : null;
}

function withEngine(labels, engineId) {
  const kept = names(labels).filter((n) => !n.startsWith('engine:'));
  if (engineId) kept.push(`engine:${engineId}`);
  return kept;
}

module.exports = { sizeOf, withSize, BASE, FOLLOW_UP, STATES, DEFINITIONS, stateOf, withState, engineOf, withEngine, names };
