// The team-branch parts of the project IDE
// (briefs/newborn-swing-brief-milestone-4-student-branch.md): the team banner,
// the changed-file dots, renaming, and the Propose change dialog.
//
// Loaded by views/web-ide.ejs only when it renders a team branch, BEFORE its
// main script, so these functions exist by the time anything calls them. This
// file only declares functions; they use the main script's TEAM, READONLY,
// files, models, gatherFileMap, renderTabs, flushAutosaves, fileUrl,
// langFromPath and refreshPreview when called. Everything from the server or
// the student is shown with textContent, never as HTML.

let teamChanged = new Set(); // paths added or changed since the branch's last commit
let teamDeleted = [];        // paths in the last commit that are gone now
let teamRefreshTimer = null;
let proposeChanges = [];
let proposeDiffEditor = null;
let proposeBusy = false;

const teamNorm = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n');
const teamHas = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

// Recomputes the changed and deleted files against the branch's head commit.
// Returns true when the set changed (the tabs need redrawing).
function computeTeamChanges() {
  const now = gatherFileMap();
  const head = TEAM.headFiles;
  const changed = new Set(Object.keys(now).filter(p => !teamHas(head, p) || teamNorm(head[p]) !== teamNorm(now[p])));
  const deleted = Object.keys(head).filter(p => !teamHas(now, p)).sort();
  const same = changed.size === teamChanged.size && [...changed].every(p => teamChanged.has(p)) &&
    deleted.join('\n') === teamDeleted.join('\n');
  teamChanged = changed;
  teamDeleted = deleted;
  return !same;
}

function refreshTeamState() {
  if (computeTeamChanges()) renderTabs();
  renderTeamBanner();
}

function scheduleTeamRefresh() {
  clearTimeout(teamRefreshTimer);
  teamRefreshTimer = setTimeout(refreshTeamState, 300);
}

function teamEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function renderTeamBanner() {
  const banner = document.getElementById('team-banner');
  if (!banner) return;
  const parts = [teamEl('span', 'team-branch', `My branch · ${TEAM.branchName}`)];

  if (READONLY) {
    parts.push(teamEl('span', 'team-note', TEAM.readOnlyText || 'Read-only.'));
    banner.replaceChildren(...withSeparators(parts));
    return;
  }

  const n = teamChanged.size + teamDeleted.length;
  const pr = TEAM.pr;
  if (pr && pr.status === 'open') parts.push(teamEl('span', 'team-pr', 'Pull request open: waiting for review'));
  else if (pr && pr.status === 'changes_requested') parts.push(teamEl('span', 'team-pr', 'Changes requested: update your branch and propose again'));
  parts.push(teamEl('span', null, n === 0 ? 'No changes since your last proposal' : `${n} ${n === 1 ? 'file' : 'files'} changed`));

  const propose = teamEl('div', 'team-propose');
  const btn = teamEl('button', 'team-propose-btn', 'Propose change');
  btn.type = 'button';
  btn.id = 'team-propose-btn';
  btn.disabled = n === 0 || proposeBusy;
  btn.addEventListener('click', openPropose);
  propose.append(btn, teamEl('span', 'team-hint', 'commit + push + pull request'));

  banner.replaceChildren(...withSeparators(parts), propose);
}

function withSeparators(parts) {
  const out = [];
  parts.forEach((p, i) => { if (i) out.push(teamEl('span', 'team-sep', '·')); out.push(p); });
  return out;
}

// Called by renderTabs for each file tab: the changed dot and the rename button.
function addTeamTabParts(tab, f) {
  if (teamChanged.has(f.path)) {
    const dot = teamEl('span', 'team-dot');
    dot.title = 'Changed since your last proposal';
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', 'changed');
    tab.appendChild(dot);
  }
  if (!READONLY) {
    const ren = teamEl('span', 'tab-rename', '✎');
    ren.title = `Rename ${f.path}`;
    ren.setAttribute('role', 'button');
    ren.setAttribute('aria-label', `Rename ${f.path}`);
    ren.addEventListener('click', (e) => { e.stopPropagation(); renameTeamFile(f.id); });
    tab.appendChild(ren);
  }
}

// Called by renderTabs after the file tabs: files deleted since the last
// proposal, struck through so the student can see what they removed.
function addTeamDeletedTabs(bar) {
  for (const path of teamDeleted) {
    const gone = teamEl('span', 'file-tab team-deleted', path);
    gone.title = `${path} was deleted since your last proposal`;
    const dot = teamEl('span', 'team-dot');
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', 'deleted');
    gone.appendChild(dot);
    bar.appendChild(gone);
  }
}

async function renameTeamFile(fileId) {
  const f = files.find(x => x.id === fileId);
  if (!f) return;
  const answer = prompt(`Rename ${f.path} to:`, f.path);
  if (answer === null) return;
  const to = answer.trim();
  if (!to || to === f.path) return;
  if (!(await flushAutosaves())) { alert('Your latest edits could not be saved, so the file was not renamed. Try again.'); return; }
  const res = await fetch(fileUrl(fileId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: to }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert(data.error || 'Could not rename the file'); return; }
  f.path = data.path;
  if (models[fileId]) monaco.editor.setModelLanguage(models[fileId], langFromPath(f.path));
  renderTabs();
  refreshTeamState();
  refreshPreview();
}

// ── Propose change ──

function setProposeStatus(text, isError) {
  const el = document.getElementById('propose-status');
  el.textContent = text || '';
  el.className = isError ? 'error' : '';
}

async function openPropose() {
  if (READONLY || proposeBusy || typeof monaco === 'undefined') return;
  proposeBusy = true;
  renderTeamBanner();
  try {
    // Edits typed in the last few seconds are saved first, as Publish does.
    if (!(await flushAutosaves())) {
      alert('Your latest edits could not be saved, so nothing was proposed. Check your connection and try again.');
      return;
    }
    const res = await fetch(`${TEAM.base}/changes`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { alert(data.error || 'Could not load your changes. Try again.'); return; }
    proposeChanges = data.changes || [];
    if (!proposeChanges.length) {
      alert('There are no changes to propose: your branch matches your last proposal.');
      return;
    }
    const list = document.getElementById('propose-files');
    const words = { added: 'new', removed: 'deleted', changed: 'changed' };
    list.replaceChildren(...proposeChanges.map((c, i) => {
      const li = document.createElement('li');
      const b = teamEl('button', null, c.path);
      b.type = 'button';
      b.append(teamEl('span', 'st', words[c.status] || c.status));
      b.addEventListener('click', () => showProposeFile(i));
      li.appendChild(b);
      return li;
    }));
    setProposeStatus('');
    const overlay = document.getElementById('propose-overlay');
    overlay.classList.add('open');
    overlay.setAttribute('aria-hidden', 'false');
    showProposeFile(0);
    document.getElementById('propose-message').focus();
  } finally {
    proposeBusy = false;
    renderTeamBanner();
  }
}

function showProposeFile(i) {
  const c = proposeChanges[i];
  if (!c) return;
  if (!proposeDiffEditor) {
    proposeDiffEditor = monaco.editor.createDiffEditor(document.getElementById('propose-diff'), {
      theme: 'vs-dark', readOnly: true, originalEditable: false, automaticLayout: true,
      renderSideBySide: true, minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on',
    });
  }
  const old = proposeDiffEditor.getModel();
  const lang = langFromPath(c.path);
  proposeDiffEditor.setModel({
    original: monaco.editor.createModel(c.before, lang),
    modified: monaco.editor.createModel(c.after, lang),
  });
  if (old) { old.original.dispose(); old.modified.dispose(); }
  document.querySelectorAll('#propose-files button').forEach((b, j) => b.classList.toggle('active', j === i));
}

function closePropose() {
  const overlay = document.getElementById('propose-overlay');
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  if (proposeDiffEditor) {
    const old = proposeDiffEditor.getModel();
    proposeDiffEditor.setModel(null);
    if (old) { old.original.dispose(); old.modified.dispose(); }
  }
}

async function submitPropose() {
  const box = document.getElementById('propose-message');
  const message = box.value.trim();
  if (message.length < TEAM.minMessage) {
    setProposeStatus(`Say what you changed and why, in at least ${TEAM.minMessage} characters.`, true);
    box.focus();
    return;
  }
  const btn = document.getElementById('propose-submit');
  btn.disabled = true;
  setProposeStatus('Proposing…');
  try {
    if (!(await flushAutosaves())) { setProposeStatus('Your latest edits could not be saved. Try again.', true); return; }
    const res = await fetch(`${TEAM.base}/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setProposeStatus(data.error || 'Could not propose your change. Try again.', true); return; }
    TEAM.headFiles = data.headFiles;
    TEAM.pr = data.pr;
    box.value = '';
    closePropose();
    refreshTeamState();
  } catch {
    setProposeStatus('Could not reach the server. Try again.', true);
  } finally {
    btn.disabled = false;
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const overlay = document.getElementById('propose-overlay');
  if (overlay && overlay.classList.contains('open')) { e.preventDefault(); closePropose(); }
});
