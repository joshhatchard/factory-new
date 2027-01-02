const IMPACT_CATEGORIES = [
  'secret exposure', 'data loss', 'access or permissions', 'money movement', 'deployment controls',
];

// Assess changed statements, with stricter treatment of declarative controls.
// Store only category names. A matching line may contain sensitive values.
function reviewImpact(diff) {
  const categories = new Set();
  let ambiguous = false;
  let workflow = false;
  let hunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      hunk = false;
      workflow = false;
    } else if (!hunk && /^(?:--- a\/|\+\+\+ b\/|rename (?:from|to) )\.github\/workflows\//.test(line)) {
      workflow = true;
    } else if (line.startsWith('@@ ')) {
      hunk = true;
    } else if (!hunk && /^(?:old|new) mode \d+$/.test(line)) {
      categories.add('access or permissions');
    } else if (hunk && /^[+-]/.test(line)) {
      const statement = line.slice(1);
      if (line.startsWith('+') && /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:gh[pousr]_[a-zA-Z0-9]{30,}|AKIA[A-Z0-9]{16}|sk_live_[a-zA-Z0-9]{20,})\b/.test(statement)) {
        categories.add('secret exposure');
      }
      if (/\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i.test(statement)
          || /\b(?:deleteMany|destroyAll)\s*\(\s*(?:\{\s*\})?\s*\)/.test(statement)) {
        categories.add('data loss');
      }
      if (/\b(?:stripe|paypal|payments)\.(?:charges|paymentIntents|refunds|transfers|payouts)\.(?:create|capture|confirm|cancel)\s*\(/i.test(statement)) {
        categories.add('money movement');
      }
      if (/^\s*(?:permissions:\s*(?:write-all|read-all|\{\s*\})|(?:contents|id-token|packages|deployments):\s*write)\s*(?:#.*)?$/.test(statement)
          || /\b(?:grantRole|revokeRole|setPermissions)\s*\(/.test(statement)
          || /"Effect"\s*:\s*"Allow"/.test(statement)) {
        categories.add('access or permissions');
      }
      if ((workflow && /\b(?:environment:\s*\S|uses:\s*[^\s]*(?:deploy|publish|release)[^\s]*|run:.*\b(?:deploy|publish|release)\b)/i.test(statement))
          || /\b(?:kubectl\s+apply|terraform\s+apply|npm\s+publish)\b/.test(statement)) {
        categories.add('deployment controls');
      }
      if (/\b(?:disable[_-]?auth|skip[_-]?auth|allow[_-]?anonymous|public[_-]?access|delete[_-]?all|force[_-]?deploy)\b/i.test(statement)
          || (workflow && /^\s*(?:permissions|environment):\s*(?:#.*)?$/.test(statement))) {
        ambiguous = true;
      }
    }
  }
  return { categories: [...categories].sort(), ambiguous };
}

module.exports = { reviewImpact, IMPACT_CATEGORIES };
