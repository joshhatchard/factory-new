/* Pure ticket-state presentation logic, shared by the renderer and tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.factoryTicketState = api;
})(typeof globalThis === 'undefined' ? this : globalThis, () => ({
  label(ticket, memory) {
    if (ticket.closed) return ['Merged', 'ok'];
    if (ticket.state === 'approved' && memory?.blockedReason) return ['Blocked', 'bad'];
    if (ticket.state === 'prOpen' && (memory?.reviewVerdict === 'concerns' || memory?.reviewRepairStatus === 'manual')) return ['Review concerns', 'bad'];
    return ({ new: ['New', ''], drafting: ['Writing up', ''], draft: ['Needs approval', 'warn'], approved: ['Queued', 'accent'], working: ['Engine working', 'accent'], prOpen: ['PR open', 'ok'], needsHelp: ['Needs help', 'bad'], split: ['Split up', ''] })[ticket.state] || [ticket.state, ''];
  },
}));
