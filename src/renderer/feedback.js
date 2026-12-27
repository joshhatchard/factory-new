/* global factory */
const $ = (s) => document.querySelector(s);

factory.invoke('feedback:init').then((init) => {
  $('#app').innerHTML = init.apps
    .map((a) => `<option value="${a.id}" ${a.id === init.defaultAppId ? 'selected' : ''}>${a.name.replace(/</g, '&lt;')}</option>`)
    .join('');
  if (init.needsPermission) $('#perm').style.display = 'flex';
  if (init.screenshot) {
    $('#shot').style.backgroundImage = `url("file://${encodeURI(init.screenshot)}")`;
  } else {
    $('#shot').style.display = 'none';
    $('#shot-toggle').style.display = 'none';
  }
  $('#hint').textContent = init.autoApprove
    ? 'Auto-approve is on: work starts right away.'
    : 'The ticket waits for your approval.';
  if (!init.apps.length) {
    $('#hint').textContent = 'Add an app in the Factory window first.';
    $('#send').disabled = true;
  }
  $('#comment').focus();
});

function send() {
  const comment = $('#comment').value.trim();
  if (!comment) return $('#comment').focus();
  $('#send').disabled = true;
  factory.invoke('feedback:submit', {
    appId: $('#app').value,
    comment,
    includeScreenshot: $('#include').checked,
  });
}

$('#send').addEventListener('click', send);
$('#cancel').addEventListener('click', () => factory.invoke('feedback:cancel'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send();
  if (e.key === 'Escape') factory.invoke('feedback:cancel');
});

$('#perm-open').addEventListener('click', () => factory.invoke('feedback:screen-settings'));
$('#perm-restart').addEventListener('click', () => factory.invoke('feedback:relaunch'));
$('#perm-try').addEventListener('click', () => factory.invoke('feedback:try-anyway'));
