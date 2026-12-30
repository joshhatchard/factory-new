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
    return findings.map(({ severity, text, followUp }) => ({ severity, text: text.trim(), followUp: severity === 'minor' && followUp }));
  } catch {
    return null;
  }
}

const formatFindings = (findings) => findings.map(({ text }) => `- ${text.replace(/\s+/g, ' ')}`).join('\n');

function reviewResult(reviewed, head) {
  const findings = reviewed.ok ? parseReview(reviewed.text) : null;
  const blockers = findings?.filter((f) => f.severity === 'blocker');
  const passed = findings !== null && !blockers.length;
  return {
    reviewedSha: passed ? head : null,
    reviewVerdict: passed ? 'clean' : reviewed.ok ? 'concerns' : null,
    reviewOutcome: blockers?.length ? formatFindings(blockers) : String(reviewed.text || '').split('\n').slice(-20).join('\n'),
    reviewMinors: findings?.filter((f) => f.severity === 'minor') || [],
    reviewRepairStatus: passed ? 'reviewed' : blockers?.length ? null : 'manual',
    blockedReason: findings === null
      ? (reviewed.ok ? 'The review could not be classified. Check the findings on this PR.' : 'The diff review did not finish. Check the PR.')
      : blockers.length ? 'A reviewer found a bug. Factory will try to fix it.' : null,
  };
}

module.exports = { cleanReview, parseReview, reviewResult, formatFindings };
