// Accept only the complete reviewer response. Free text remains available for
// manual review and can never certify a head.
function cleanReview(text) { return String(text || '').trim() === 'REVIEW: clean'; }

function parseReview(text) {
  if (cleanReview(text)) return [];
  const result = String(text || '').trim();
  if (!result.startsWith('REVIEW: findings\n') || result.length > 16000) return null;
  try {
    const findings = JSON.parse(result.slice('REVIEW: findings\n'.length));
    if (!Array.isArray(findings) || !findings.length || findings.length > 12) return null;
    if (findings.some((f) => !f || !['blocker', 'minor'].includes(f.severity)
      || typeof f.text !== 'string' || !f.text.trim() || f.text.length > 1000
      || (f.severity === 'minor' && typeof f.followUp !== 'boolean'))) return null;
    return findings.map(({ severity, text, followUp, identity }) => ({
      severity, text: text.trim(), followUp: severity === 'minor' && followUp,
      ...(severity === 'blocker' && validIdentity(identity) ? { identity: { path: identity.path, anchor: identity.anchor, invariant: identity.invariant } } : {}),
    }));
  } catch {
    return null;
  }
}

const formatFindings = (findings) => findings.map(({ text }) => `- ${text.replace(/\s+/g, ' ')}`).join('\n');

function validIdentity(identity) {
  const token = (value) => typeof value === 'string' && /^[\w.$:-]{1,120}$/.test(value);
  return identity && typeof identity.path === 'string' && identity.path.length <= 240
    && token(identity.anchor) && token(identity.invariant);
}

function validBlockers(blockers) {
  return Array.isArray(blockers) && blockers.length > 0 && blockers.length <= 12
    && blockers.every((finding) => typeof finding?.text === 'string' && finding.text.trim()
      && finding.text.length <= 1000);
}

function compareBlockers(prior, current) {
  if (!validBlockers(prior) || !validBlockers(current)) return 'unknown';
  const textKey = (finding) => finding.text.replace(/\s+/g, ' ').trim().toLowerCase();
  let uncertain = false;
  for (const next of current) {
    for (const old of prior) {
      if (textKey(old) === textKey(next)) return 'repeated';
      const a = old.identity;
      const b = next.identity;
      if (!validIdentity(a) || !validIdentity(b)) {
        uncertain = true;
        continue;
      }
      const sameSite = a.path === b.path && a.anchor === b.anchor;
      const sameInvariant = a.invariant === b.invariant;
      if (sameSite && sameInvariant) return 'repeated';
      // A changed name, location, or invariant alone could be the same bug.
      if (sameSite || sameInvariant) uncertain = true;
    }
  }
  return uncertain ? 'unknown' : 'new';
}

function reviewResult(reviewed, head, { branch, ticket, changedFiles = [] } = {}) {
  const findings = reviewed.ok ? parseReview(reviewed.text) : null;
  const blockers = findings?.filter((f) => f.severity === 'blocker');
  const passed = findings !== null && !blockers.length;
  return {
    reviewedSha: passed ? head : null,
    reviewVerdict: passed ? 'clean' : reviewed.ok ? 'concerns' : null,
    reviewOutcome: blockers?.length ? formatFindings(blockers) : String(reviewed.text || '').split('\n').slice(-20).join('\n'),
    blockerReview: blockers?.length ? {
      head, branch, ticket,
      blockers: blockers.map(({ text, identity }) => ({
        text, ...(identity && changedFiles.includes(identity.path) ? { identity } : {}),
      })),
    } : null,
    reviewMinors: findings?.filter((f) => f.severity === 'minor') || [],
    reviewRepairStatus: passed ? 'reviewed' : blockers?.length ? null : 'manual',
    blockedReason: findings === null
      ? (reviewed.ok ? 'The review could not be classified. Check the findings on this PR.' : 'The diff review did not finish. Check the PR.')
      : blockers.length ? 'The reviewer found a blocker.' : null,
  };
}

module.exports = { cleanReview, parseReview, reviewResult, formatFindings, validBlockers, compareBlockers };
