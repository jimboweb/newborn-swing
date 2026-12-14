// The conflict screen for Pull
// (briefs/newborn-swing-brief-milestone-6-pull-conflicts.md, section 6).
//
// Loaded by views/web-ide.ejs only for a team branch, before its main script.
// It walks the student through each conflict one at a time, in plain words,
// and rebuilds each conflicted file from the merge's chunks and the student's
// choices: there are never any <<<<<<< markers. Nothing is written until the
// student clicks Submit; Cancel just closes the screen. Every piece of file
// content is shown with textContent or in a textarea, never as HTML.

let conflictState = null; // { pull, items, choices, edits, index, reviewing }

const CONFLICT_TEXT = {
  lines: 'You and your team changed the same lines, or lines right next to each other, so Newborn Swing can\'t tell which to keep.',
  'deleted-theirs-changed-ours': 'Main deleted this file. You changed it.',
  'deleted-ours-changed-theirs': 'You deleted this file. Main changed it.',
  'added-differently': 'You and main both added a file called',
};

// One entry per thing to decide: each region of a line conflict, and each
// file-level conflict.
function conflictItems(conflicts) {
  const items = [];
  for (const c of conflicts) {
    if (c.kind === 'lines') c.regions.forEach((region, r) => items.push({ conflict: c, region, r }));
    else items.push({ conflict: c });
  }
  return items;
}

// The choices for one item: [{ key, label }].
function conflictChoices(item) {
  const c = item.conflict;
  if (c.kind === 'lines' || c.reason === 'added-differently') {
    return [
      { key: 'main', label: c.kind === 'lines' ? 'Keep main' : "Keep main's" },
      { key: 'mine', label: 'Keep mine' },
      { key: 'both', label: 'Keep both' },
      { key: 'edit', label: 'Edit by hand' },
    ];
  }
  if (c.reason === 'deleted-theirs-changed-ours') return [{ key: 'mine', label: 'Keep my version' }, { key: 'delete', label: 'Delete it' }];
  return [{ key: 'main', label: "Keep main's version" }, { key: 'delete', label: 'Delete it' }];
}

const joinLines = lines => lines.join('\n');
// Main's content, then the student's, as one text (for Keep both and the
// Edit by hand starting point of a both-added file).
function bothText(theirs, ours) {
  const a = theirs || '', b = ours || '';
  if (!a) return b;
  return (a.endsWith('\n') ? a : a + '\n') + b;
}
function startingEdit(item) {
  if (item.region) return joinLines(item.region.theirs.concat(item.region.ours));
  return bothText(item.conflict.theirs, item.conflict.ours);
}

// The lines one region resolves to.
function regionLines(i) {
  const { region } = conflictState.items[i];
  switch (conflictState.choices[i]) {
    case 'main': return region.theirs;
    case 'mine': return region.ours;
    case 'both': return region.theirs.concat(region.ours);
    case 'edit': return conflictState.edits[i].split('\n');
    default: return null;
  }
}

// { path: content | null } for every conflicted path, rebuilt from the
// choices (null = delete it). Returns null if anything is still undecided.
function resolvedFiles() {
  const s = conflictState;
  if (s.choices.some(c => !c)) return null;
  const out = {};
  for (const c of s.pull.conflicts) {
    if (c.kind === 'lines') {
      const lines = [];
      for (const chunk of c.chunks) {
        if (chunk.lines) { lines.push(...chunk.lines); continue; }
        const i = s.items.findIndex(it => it.conflict === c && it.r === chunk.region);
        lines.push(...regionLines(i));
      }
      out[c.path] = joinLines(lines);
    } else {
      const i = s.items.findIndex(it => it.conflict === c);
      const choice = s.choices[i];
      out[c.path] = choice === 'delete' ? null
        : choice === 'main' ? c.theirs
        : choice === 'mine' ? c.ours
        : choice === 'both' ? bothText(c.theirs, c.ours)
        : s.edits[i];
    }
  }
  return out;
}

// ── Showing it ──

function cEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

// One side of a line conflict: context above and below, muted, with the
// conflicting lines highlighted.
function conflictPane(title, before, lines, after) {
  const pane = cEl('div', 'conflict-pane');
  pane.appendChild(cEl('div', 'conflict-pane-title', title));
  const pre = cEl('pre', 'conflict-code');
  for (const l of before) pre.appendChild(cEl('div', 'ctx', l || ' '));
  if (!lines.length) pre.appendChild(cEl('div', 'hit empty', '(no lines here)'));
  for (const l of lines) pre.appendChild(cEl('div', 'hit', l || ' '));
  for (const l of after) pre.appendChild(cEl('div', 'ctx', l || ' '));
  pane.appendChild(pre);
  return pane;
}

function filePane(title, content) {
  const pane = cEl('div', 'conflict-pane');
  pane.appendChild(cEl('div', 'conflict-pane-title', title));
  const pre = cEl('pre', 'conflict-code');
  if (content === null || content === undefined) pre.appendChild(cEl('div', 'hit empty', '(deleted)'));
  else pre.appendChild(cEl('div', 'hit', content || ' '));
  pane.appendChild(pre);
  return pane;
}

function renderConflict() {
  const s = conflictState;
  const body = document.getElementById('conflict-body');
  const total = s.items.length;
  document.getElementById('conflict-back').disabled = s.reviewing ? false : s.index === 0;
  document.getElementById('conflict-next').hidden = s.reviewing || s.index === total - 1;
  const finish = document.getElementById('conflict-finish');
  finish.hidden = s.reviewing;
  finish.disabled = s.choices.some(c => !c);
  document.getElementById('conflict-submit').hidden = !s.reviewing;
  setConflictStatus('');

  if (s.reviewing) {
    document.getElementById('conflict-step').textContent = 'Last look before you finish';
    const files = resolvedFiles();
    const parts = [cEl('p', 'conflict-explain', 'This is what these files will be in your branch. Nothing has changed yet: click Submit to save it, or Back to change a choice.')];
    for (const path of Object.keys(files).sort()) {
      const block = cEl('div', 'conflict-result');
      block.appendChild(cEl('div', 'conflict-pane-title', files[path] === null ? `${path} (will be deleted)` : path));
      if (files[path] !== null) block.appendChild(cEl('pre', 'conflict-code result', files[path] || ' '));
      parts.push(block);
    }
    body.replaceChildren(...parts);
    return;
  }

  const item = s.items[s.index];
  const c = item.conflict;
  document.getElementById('conflict-step').textContent = `Conflict ${s.index + 1} of ${total} · ${c.path}`;
  const parts = [];
  if (c.kind === 'lines') {
    parts.push(cEl('p', 'conflict-explain', CONFLICT_TEXT.lines));
    const panes = cEl('div', 'conflict-panes');
    panes.append(
      conflictPane('Main now says', item.region.before, item.region.theirs, item.region.after),
      conflictPane('You wrote', item.region.before, item.region.ours, item.region.after),
    );
    parts.push(panes);
  } else {
    const explain = cEl('p', 'conflict-explain', CONFLICT_TEXT[c.reason]);
    if (c.reason === 'added-differently') explain.append(' ', cEl('code', null, c.path), '.');
    parts.push(explain);
    const panes = cEl('div', 'conflict-panes');
    panes.append(filePane("Main's version", c.theirs), filePane('Your version', c.ours));
    parts.push(panes);
  }

  const choices = cEl('div', 'conflict-choices');
  choices.setAttribute('role', 'radiogroup');
  for (const ch of conflictChoices(item)) {
    const b = cEl('button', 'conflict-choice', ch.label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(s.choices[s.index] === ch.key));
    b.classList.toggle('chosen', s.choices[s.index] === ch.key);
    b.addEventListener('click', () => {
      s.choices[s.index] = ch.key;
      if (ch.key === 'edit' && s.edits[s.index] === undefined) s.edits[s.index] = startingEdit(item);
      renderConflict();
    });
    choices.appendChild(b);
  }
  parts.push(choices);

  if (s.choices[s.index] === 'edit') {
    const label = cEl('label', 'conflict-edit-label', 'Your version of these lines (main\'s first, then yours: change it however you like)');
    const area = cEl('textarea', 'conflict-edit');
    area.id = 'conflict-edit';
    label.htmlFor = area.id;
    area.spellcheck = false;
    area.value = s.edits[s.index];
    area.addEventListener('input', () => { s.edits[s.index] = area.value; });
    parts.push(label, area);
  }
  body.replaceChildren(...parts);
}

function setConflictStatus(text, isError) {
  const el = document.getElementById('conflict-status');
  el.textContent = text || '';
  el.className = isError ? 'error' : '';
}

function openConflicts(pull) {
  conflictState = { pull, items: conflictItems(pull.conflicts), choices: [], edits: [], index: 0, reviewing: false };
  conflictState.choices = conflictState.items.map(() => null);
  const overlay = document.getElementById('conflict-overlay');
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  renderConflict();
  document.getElementById('conflict-title').focus();
}

// Cancel: nothing was written, so there's nothing to undo.
function closeConflicts() {
  conflictState = null;
  const overlay = document.getElementById('conflict-overlay');
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  document.getElementById('conflict-body').replaceChildren();
}

function conflictBack() {
  const s = conflictState;
  if (s.reviewing) s.reviewing = false;
  else if (s.index > 0) s.index--;
  renderConflict();
}

function conflictNext() {
  const s = conflictState;
  if (s.index < s.items.length - 1) s.index++;
  renderConflict();
}

function conflictFinish() {
  if (conflictState.choices.some(c => !c)) return;
  conflictState.reviewing = true;
  renderConflict();
}

async function conflictSubmit() {
  const s = conflictState;
  const resolutions = resolvedFiles();
  if (!resolutions) return;
  const btn = document.getElementById('conflict-submit');
  btn.disabled = true;
  setConflictStatus('Saving…');
  try {
    const res = await fetch(`${TEAM.base}/pull/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mainHead: s.pull.mainHead, token: s.pull.token, resolutions }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) { location.href = `${TEAM.base}?pulled=1`; return; }
    setConflictStatus(data.error || 'Could not save. Try again.', true);
    if (data.restart) {
      // Main or the files moved: start the pull again from the beginning.
      setTimeout(async () => {
        closeConflicts();
        await startTeamPull();
      }, 2500);
    }
  } catch {
    setConflictStatus('Could not reach the server. Try again.', true);
  } finally {
    btn.disabled = false;
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const overlay = document.getElementById('conflict-overlay');
  if (overlay && overlay.classList.contains('open')) { e.preventDefault(); closeConflicts(); }
});
