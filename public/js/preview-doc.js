// Builds the page a project preview shows. Shared by the project IDE and
// the team pages (briefs/newborn-swing-brief-milestone-4-student-branch.md);
// moved here unchanged from views/web-ide.ejs. CSS and JS files the page
// links to are inlined, its links post to the parent instead of navigating,
// the console agent goes in first, and a heartbeat goes in when it has scripts.
//
// PreviewDoc.build(fileMap, path) returns
//   { html, scriptBlocks, missingScripts, hasScripts }
// scriptBlocks maps each script's sourceURL name to { file, firstLine, docLine },
// for turning console error lines back into the student's own file and line.
// The html must only ever go into a sandboxed frame (public/js/preview-frame.js).
(function () {
    // ── Preview ──
    // Intercepts clicks inside the preview and posts the intent to the
    // parent instead of navigating. A srcdoc/document.write()'d iframe has
    // no real URL of its own for its project's relative links to resolve
    // against, so a plain <a href="farms.html"> would otherwise resolve
    // against THIS page's own address and 500. See briefs/FIX-preview-links.md.
    // NOTE: this text lives inside THIS page's own inline script tag. Any
    // closing script tag written into it must stay escaped with a
    // backslash (like the heartbeat script below does), or the HTML
    // parser ends this whole block early and breaks the page before any
    // of this code ever runs — the parser doesn't know JS comments or
    // strings exist, it just scans raw bytes (same class of bug already
    // hit once with the heartbeat script below).
    const NAV_INJECT = `
<script>
(function () {
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a');
    if (!a) return;
    var raw = a.getAttribute('href');
    if (raw === null) return;
    if (raw.charAt(0) === '#') return; // in-page anchor: let the browser handle it
    e.preventDefault();
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(raw);
    if (scheme && /^https?$/i.test(scheme[1])) {
      // A web address: the browser opens it in a new tab by itself (the
      // sandbox allows popups), so the IDE never navigates for the page.
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
      return;
    }
    e.preventDefault();
    var kind = scheme ? 'special' : 'internal'; // special: mailto:, tel:, etc.
    parent.postMessage({ __previewNav: true, kind: kind, href: raw }, '*');
  }, true);
})();
<\/script>`;

    // ── Console agent (briefs/newborn-swing-console-brief.md) ──
    // Runs INSIDE the preview frame, never here: CONSOLE_INJECT below
    // serializes it with toString(), so it must not touch anything from this
    // page's scope. Injected first in the preview's <head> so it is in place
    // before any of the student's scripts run. It wraps console.log/info/
    // warn/error, reports uncaught errors and unhandled promise rejections
    // (how an unhandled failed fetch() shows up), and formats every value to
    // plain text up front — functions and DOM nodes can't be posted as-is.
    // Same writing rule as NAV_INJECT: nothing in here may contain a
    // closing script tag.
    function previewConsoleAgent() {
      var MAX_DEPTH = 3, MAX_ITEMS = 100, MAX_KEYS = 50, MAX_TEXT = 2000, MAX_PER_SEC = 100;

      function send(msg) {
        msg.__nsConsole = true;
        try { parent.postMessage(msg, '*'); } catch (e) { /* parent gone */ }
      }

      // Rate limit, so a runaway loop doesn't flood the IDE with messages:
      // past MAX_PER_SEC in one second, count instead of send, and report
      // the count once ("N more messages hidden") when the second is up.
      var windowStart = 0, sentInWindow = 0, hidden = 0, flushTimer = null;
      function flushHidden() {
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        if (hidden) { send({ type: 'hidden', count: hidden }); hidden = 0; }
      }
      function allow() {
        var now = Date.now();
        if (now - windowStart >= 1000) { flushHidden(); windowStart = now; sentInWindow = 0; }
        if (sentInWindow < MAX_PER_SEC) { sentInWindow++; return true; }
        hidden++;
        if (!flushTimer) flushTimer = setTimeout(flushHidden, 1000 - (now - windowStart));
        return false;
      }

      function cap(s) { return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '…' : s; }
      function indent(s) { return '  ' + s.replace(/\n/g, '\n  '); }
      function keyText(k) { return /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k); }

      function fmtNode(n) {
        if (n.nodeType === 1) {
          var s = '<' + n.tagName.toLowerCase();
          if (n.id) s += ' id="' + n.id + '"';
          var cls = n.getAttribute('class');
          if (cls) s += ' class="' + cls + '"';
          return s + '>';
        }
        if (n.nodeType === 3) return '#text ' + JSON.stringify(n.textContent.length > 50 ? n.textContent.slice(0, 50) + '…' : n.textContent);
        return n.nodeName.toLowerCase();
      }

      // top: a string straight from console.log prints bare; strings inside
      // an array or object keep their quotes so "7" and 7 look different.
      function fmt(v, top, depth, seen) {
        var t = typeof v;
        if (t === 'string') return top ? v : JSON.stringify(v);
        if (v === null || t === 'number' || t === 'boolean' || t === 'undefined') return String(v);
        if (t === 'bigint') return String(v) + 'n';
        if (t === 'symbol') return v.toString();
        if (t === 'function') return '[function]';
        if (v instanceof Error) return v.name + ': ' + v.message;
        if (typeof Node === 'function' && v instanceof Node) return fmtNode(v);
        if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toString();
        if (depth >= MAX_DEPTH || seen.indexOf(v) !== -1) return '[...]';
        seen.push(v);
        try {
          var parts = [], i;
          if (Array.isArray(v)) {
            if (!v.length) return '[]';
            var n = Math.min(v.length, MAX_ITEMS), allObjects = true;
            for (i = 0; i < n; i++) {
              parts.push(fmt(v[i], false, depth + 1, seen));
              if (!v[i] || typeof v[i] !== 'object') allObjects = false;
            }
            if (v.length > n) parts.push('… ' + (v.length - n) + ' more');
            // An array of objects (D1's list of dishes) gets one object per line.
            if (allObjects) return '[\n' + parts.map(indent).join(',\n') + '\n]';
            return '[ ' + parts.join(', ') + ' ]';
          }
          var ctor = v.constructor && v.constructor.name;
          var prefix = ctor && ctor !== 'Object' ? ctor + ' ' : '';
          if (v instanceof Map) {
            v.forEach(function (val, key) {
              if (parts.length < MAX_KEYS) parts.push(fmt(key, false, depth + 1, seen) + ' => ' + fmt(val, false, depth + 1, seen));
            });
          } else if (v instanceof Set) {
            v.forEach(function (val) {
              if (parts.length < MAX_KEYS) parts.push(fmt(val, false, depth + 1, seen));
            });
          } else {
            var keys = Object.keys(v);
            for (i = 0; i < keys.length && i < MAX_KEYS; i++) {
              var shown;
              try { shown = fmt(v[keys[i]], false, depth + 1, seen); } catch (e) { shown = '[error reading value]'; }
              parts.push(keyText(keys[i]) + ': ' + shown);
            }
            if (keys.length > MAX_KEYS) parts.push('… ' + (keys.length - MAX_KEYS) + ' more');
          }
          return prefix + (parts.length ? '{ ' + parts.join(', ') + ' }' : '{}');
        } finally {
          seen.pop();
        }
      }

      function safeFmt(v) {
        try { return cap(fmt(v, true, 0, [])); } catch (e) { return '[value that could not be shown]'; }
      }

      ['log', 'info', 'warn', 'error'].forEach(function (method) {
        var original = console[method];
        console[method] = function () {
          if (allow()) {
            var values = [];
            for (var i = 0; i < arguments.length; i++) values.push(safeFmt(arguments[i]));
            send({ type: method, values: values });
          }
          // The browser's own console still gets the original call.
          if (original) return original.apply(console, arguments);
        };
      });

      window.addEventListener('error', function (e) {
        if (!allow()) return;
        send({
          type: 'uncaught',
          values: [cap(String(e.message || 'Script error.'))],
          file: String(e.filename || ''),
          line: e.lineno || 0,
          samePage: e.filename === location.href,
        });
      });

      window.addEventListener('unhandledrejection', function (e) {
        if (!allow()) return;
        send({ type: 'uncaught', values: ['(in promise) ' + safeFmt(e.reason)] });
      });

      send({ type: 'page-loaded' });
    }
    const CONSOLE_INJECT = '<script>(' + previewConsoleAgent.toString() + ')();<\/script>';

    // One attribute's value from a tag's attribute text, read the way a
    // browser reads it: spaces allowed around the =, the value in double
    // quotes, single quotes or none, and surrounding spaces in it ignored.
    // Returns null when the tag doesn't have it (data-src is not src).
    function attrValue(attrs, name) {
      const re = new RegExp(`(?:^|[\\s"'])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
      const m = re.exec(attrs);
      return m ? (m[1] ?? m[2] ?? m[3]).trim() : null;
    }

    function buildPreviewDoc(fileMap, path) {
      path = path || 'index.html';
      let previewScriptBlocks = new Map();
      let previewMissingScripts = [];
      let previewHasScripts = false;
      const result = html => ({ html, scriptBlocks: previewScriptBlocks, missingScripts: previewMissingScripts, hasScripts: previewHasScripts });
      let html = fileMap[path];
      if (!html) {
        return result(path === 'index.html'
          ? `<html><body style="font-family:sans-serif;padding:2rem;color:#666">
              <p>Add an <code>index.html</code> file to see a preview here.</p>
            </body></html>`
          : `<html><body style="font-family:sans-serif;padding:2rem;color:#666">
              <p>There is no file called ${path}.</p>
            </body></html>`);
      }


      // Tag the page's own inline <script> blocks with a sourceURL so the
      // console can name the file and line of an error inside one. Must run
      // first, while offsets still match the student's file. Blocks that
      // aren't JavaScript (e.g. type="application/json") are left alone —
      // a trailing comment would break them.
      let inlineCount = 0;
      html = html.replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/gi, (whole, open, attrs, body, close, offset, src) => {
        if (!body.trim() || /\bsrc\s*=/i.test(attrs)) return whole;
        const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
        if (type && !/^(text\/javascript|application\/javascript|module)$/i.test(type[1])) return whole;
        const name = `ns-inline-${++inlineCount}`;
        // Line 1 of the block is the line its <script> tag ends on.
        previewScriptBlocks.set(name, { file: path, firstLine: src.slice(0, offset + open.length).split('\n').length });
        return `${open}${body}\n//# sourceURL=${name}\n${close}`;
      });

      // Inline <link rel="stylesheet" href="..."> → <style>
      html = html.replace(/<link\b([^>]*)>/gi, (tag, attrs) => {
        const rel = attrValue(attrs, 'rel');
        if (!rel || !rel.toLowerCase().split(/\s+/).includes('stylesheet')) return tag;
        const href = attrValue(attrs, 'href');
        if (!href) return '';
        return (href in fileMap)
          ? `<style>\n${fileMap[href]}\n</style>`
          : '';
      });

      // Inline <script src="..."><\/script> → <script>. A browser ignores
      // anything between the tags when there's a src, so spaces or a line
      // break there are fine too.
      html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (tag, attrs) => {
        const src = attrValue(attrs, 'src');
        if (!src) return tag;
        if (!(src in fileMap)) {
          // A real browser would log a 404 in developer tools, which
          // students can't open — say so in the console instead. Web
          // addresses (a library from a CDN) aren't project files.
          if (!/^([a-z][a-z0-9+.-]*:)?\/\//i.test(src)) previewMissingScripts.push(src);
          return '';
        }
        // The file's line 1 is the block's line 2 (after the leading \n).
        const name = src.replace(/\s/g, '%20');
        previewScriptBlocks.set(name, { file: src, firstLine: 0 });
        return `<script>\n${fileMap[src]}\n//# sourceURL=${name}\n<\/script>`;
      });

      // Only inject heartbeat when the page has scripts; otherwise a malformed
      // tag like <p (no >) causes the parser to treat <script> as an attribute
      // name, leaving the heartbeat text visible on the page.
      previewHasScripts = /<script\b/i.test(html);
      if (previewHasScripts) {
        const heartbeat = `<script>window.parent.postMessage({type:"preview-ready"},"*")<\/script>`;
        html = /(<\/body>)/i.test(html)
          ? html.replace(/<\/body>/i, heartbeat + '\n</body>')
          : html + '\n' + heartbeat;
      }

      // Injected last (unconditionally — unlike the heartbeat above, plain
      // pages with no <script> of their own still need working links), so
      // it wins if anything else also listens for clicks.
      html = /(<\/body>)/i.test(html)
        ? html.replace(/<\/body>/i, NAV_INJECT + '\n</body>')
        : html + '\n' + NAV_INJECT;

      // The console agent goes in FIRST — before any student script — so
      // nothing they write can run before console.log is wrapped. Right after
      // <head> (or <html>, or the doctype, so a doctype stays first and the
      // page stays in standards mode). [^<>] keeps a malformed `<head` with
      // no `>` from matching across into the next tag.
      const start = /<head\b[^<>]*>/i.exec(html) || /<html\b[^<>]*>/i.exec(html) || /^\s*<!doctype\b[^<>]*>/i.exec(html);
      const at = start ? start.index + start[0].length : 0;
      html = html.slice(0, at) + CONSOLE_INJECT + html.slice(at);

      // Where each tagged script's body starts in the FINAL page. A srcdoc
      // page (public/js/preview-frame.js) reports an error's line counted
      // from the top of the whole page, not from the start of its script, so
      // consoleErrorPlace needs this to turn it back into a line of the file.
      for (const [name, block] of previewScriptBlocks) {
        const tagged = html.indexOf('//# sourceURL=' + name + '\n');
        if (tagged === -1) continue;
        const open = html.lastIndexOf('<script', tagged);
        const bodyStart = html.indexOf('>', open) + 1;
        block.docLine = html.slice(0, bodyStart).split('\n').length;
      }

      return result(html);
    }

    window.PreviewDoc = { build: buildPreviewDoc };
})();
