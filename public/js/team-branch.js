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

// True when the file at path is the same as main's version from the last pull
// (both missing counts as the same): main brought it, not the student.
function teamFromMain(now, path) {
  const base = TEAM.baseFiles;
  if (!base) return false;
  const inBase = teamHas(base, path), inNow = teamHas(now, path);
  return inBase === inNow && (!inBase || teamNorm(base[path]) === teamNorm(now[path]));
}

// Recomputes the student's own changed and deleted files since their last
// proposal: differences from the head commit, leaving out files that just
// match main's version from a pull (milestone 6). Returns true when the set
// changed (the tabs need redrawing).
function computeTeamChanges() {
  const now = gatherFileMap();
  const head = TEAM.headFiles;
  const changed = new Set(Object.keys(now).filter(p =>
    (!teamHas(head, p) || teamNorm(head[p]) !== teamNorm(now[p])) && !teamFromMain(now, p)));
  const deleted = Object.keys(head).filter(p => !teamHas(now, p) && !teamFromMain(now, p)).sort();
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
  const status = teamPrStatus(TEAM.pr);
  if (status) parts.push(status);
  renderTeamPinned(TEAM.pr);
  renderTeamBehind();
  parts.push(teamEl('span', null, n === 0 ? 'No changes since your last proposal' : `${n} ${n === 1 ? 'file' : 'files'} changed`));

  const propose = teamEl('div', 'team-propose');
  const btn = teamEl('button', 'team-propose-btn', 'Propose change');
  btn.type = 'button';
  btn.id = 'team-propose-btn';
  btn.disabled = (n === 0 && !teamCanRecordPull()) || proposeBusy;
  btn.addEventListener('click', openPropose);
  propose.append(btn, teamEl('span', 'team-hint', 'commit + push + pull request'));

  banner.replaceChildren(...withSeparators(parts), propose);
}

// The pull request's status for the banner (milestone 5, brief section 7),
// with unread comments and a link to the pull request page; or null.
function teamPrStatus(pr) {
  if (!pr) return null;
  let text = null, cls = 'team-pr';
  let pullButton = false;
  if (pr.status === 'open' && pr.needsPull && TEAM.baseFiles && !TEAM.behind) {
    // Pulled and resolved since proposing: the reviewer needs the new version.
    text = 'Now propose your change again so the reviewer can merge it.';
  } else if (pr.status === 'open') {
    text = pr.needsPull
      ? "Your pull request can't be merged until you pull main into your branch."
      : 'Pull request open: waiting for review';
    pullButton = pr.needsPull && !!TEAM.behind;
  } else if (pr.status === 'changes_requested') {
    text = 'Changes requested: change your branch and propose again';
  } else if (pr.status === 'declined') {
    text = 'Your pull request was declined';
  } else if (pr.status === 'merged' && pr.mergedNotice) {
    text = 'Your change was merged into main';
    cls = 'team-pr team-good';
  }
  if (!text) return null;
  const el = teamEl('span', cls, text);
  if (pr.url) {
    el.append(' (');
    const a = teamEl('a', null, pr.unread ? `${pr.unread} unread ${pr.unread === 1 ? 'comment' : 'comments'}` : 'view');
    a.href = pr.url;
    el.append(a, ')');
  }
  if (pullButton) el.append(' ', teamPullButton());
  return el;
}

// ── Pull (milestone 6) ──

let pullBusy = false;

function teamPullButton() {
  const b = teamEl('button', 'team-pull-btn', 'Pull');
  b.type = 'button';
  b.disabled = pullBusy;
  b.title = 'Bring main\'s new changes into your branch';
  b.addEventListener('click', startTeamPull);
  return b;
}

// "Main has N new changes · Pull", under the banner, with the list of those
// changes on hover or tap. Prominent when the branch was opened behind main.
function renderTeamBehind() {
  const box = document.getElementById('team-behind');
  if (!box) return;
  const b = TEAM.behind;
  if (READONLY || !b) {
    box.hidden = !TEAM.justPulled || READONLY;
    if (!box.hidden) {
      box.className = 'team-behind uptodate';
      box.replaceChildren(teamEl('span', null, "You're up to date with main."));
    }
    return;
  }
  box.hidden = false;
  box.className = 'team-behind';
  const n = b.count;
  const count = teamEl('button', 'team-behind-count',
    n ? `Main has ${n} new ${n === 1 ? 'change' : 'changes'}` : 'Main has new changes');
  count.type = 'button';
  count.setAttribute('aria-expanded', 'false');
  const list = teamEl('ul', 'team-behind-list');
  list.hidden = true;
  // An undo (milestone 7) has no author: its title already says "Teacher undid".
  const who = c => (c.undo ? null : (c.mine ? 'you' : c.author));
  for (const c of b.list) {
    const li = teamEl('li', null, c.title);
    if (who(c)) li.append(teamEl('span', 'team-behind-who', ` · ${who(c)}`));
    list.appendChild(li);
  }
  count.title = b.list.map(c => (who(c) ? `${c.title} (${who(c)})` : c.title)).join('\n');
  count.addEventListener('click', () => {
    list.hidden = !list.hidden;
    count.setAttribute('aria-expanded', String(!list.hidden));
  });
  box.replaceChildren(count, teamEl('span', 'team-sep', '·'), teamPullButton(),
    teamEl('span', 'team-behind-hint', "Pull first, so you're working on the latest version."), list);
}

async function startTeamPull() {
  if (READONLY || pullBusy || proposeBusy) return;
  pullBusy = true;
  renderTeamBanner();
  try {
    // Edits typed in the last few seconds are part of the pull ("ours").
    if (!(await flushAutosaves())) {
      alert('Your latest edits could not be saved, so nothing was pulled. Check your connection and try again.');
      return;
    }
    const res = await fetch(`${TEAM.base}/pull`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { alert(data.error || 'Could not pull. Try again.'); return; }
    if (data.conflicts) { openConflicts(data); return; }
    location.href = `${TEAM.base}?pulled=1`;
  } catch {
    alert('Could not reach the server. Try again.');
  } finally {
    pullBusy = false;
    renderTeamBanner();
  }
}

// The reviewer's comment, pinned under the banner while changes are
// requested (until the student proposes again) or after a decline.
function renderTeamPinned(pr) {
  const box = document.getElementById('team-pinned');
  if (!box) return;
  const show = pr && pr.pinned && (pr.status === 'changes_requested' || pr.status === 'declined');
  box.hidden = !show;
  if (!show) { box.replaceChildren(); return; }
  const declined = pr.status === 'declined';
  box.className = declined ? 'team-pinned declined' : 'team-pinned';
  const parts = [
    teamEl('strong', null, `${pr.pinned.who} ${declined ? 'declined it' : 'asked for changes'}: `),
    document.createTextNode(pr.pinned.body || ''),
  ];
  if (declined) parts.push(document.createTextNode('\nYour work is still on your branch. You can change it and propose again.'));
  box.replaceChildren(...parts);
}

// After a pull, proposing records it on the open pull request even with no
// new changes of the student's own (the server allows exactly this case).
function teamCanRecordPull() {
  return !!TEAM.baseFiles && !!TEAM.pr && (TEAM.pr.status === 'open' || TEAM.pr.status === 'changes_requested');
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
    if (!proposeChanges.length && !teamCanRecordPull()) {
      alert('There are no changes to propose: your branch matches your last proposal.');
      return;
    }
    renderProposeTasks(data.tasks || []);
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
    setProposeStatus(proposeChanges.length ? '' :
      'No new changes of your own since your last proposal. Proposing records your pull, so the reviewer can merge your change.');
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

// "This finishes task:" (milestone 7): the student's own claimed tasks. The
// one already linked to their latest pull request starts selected.
function renderProposeTasks(tasks) {
  const row = document.getElementById('propose-task-row');
  const sel = document.getElementById('propose-task');
  if (!row || !sel) return;
  const none = teamEl('option', null, '(none)');
  none.value = '';
  sel.replaceChildren(none, ...tasks.map(t => {
    const o = teamEl('option', null, t.title);
    o.value = String(t.id);
    o.selected = !!t.selected;
    return o;
  }));
  row.hidden = !tasks.length;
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
    const taskSel = document.getElementById('propose-task');
    const taskId = taskSel && !document.getElementById('propose-task-row').hidden && taskSel.value ? Number(taskSel.value) : null;
    const res = await fetch(`${TEAM.base}/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, taskId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setProposeStatus(data.error || 'Could not propose your change. Try again.', true); return; }
    TEAM.headFiles = data.headFiles;
    TEAM.baseFiles = null; // the proposal recorded the pull
    TEAM.justPulled = false;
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
