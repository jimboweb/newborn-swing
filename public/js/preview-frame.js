// Shared helper for every iframe that runs student-written HTML or
// JavaScript (briefs/newborn-swing-brief-preview-sandbox.md).
//
// The frame is sandboxed WITHOUT allow-same-origin, so student code runs in
// an opaque, isolated origin: it can't read the app's cookies, can't make
// signed-in requests as whoever is viewing it (a teacher, for instance), and
// can't reach into this page. Without allow-top-navigation it can't navigate
// the IDE away either. allow-modals keeps alert() working; allow-popups lets
// external links open in a new tab.
//
// Because the frame is isolated, the page can't be written into it from
// outside (no contentDocument / document.write): it goes in as srcdoc, on a
// brand-new iframe every time. A new frame also starts with fresh globals,
// and loading it adds no entry to the browser's back-button history.
// All communication with the frame is postMessage; check event.source
// against the frame's contentWindow, never event.origin (it is "null").
(function () {
  var SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox';

  // Replaces oldFrame with a new sandboxed iframe showing html, keeping its
  // id, class and title. Returns the new iframe.
  function replace(oldFrame, html) {
    var frame = document.createElement('iframe');
    if (oldFrame.id) frame.id = oldFrame.id;
    if (oldFrame.className) frame.className = oldFrame.className;
    if (oldFrame.title) frame.title = oldFrame.title;
    frame.setAttribute('sandbox', SANDBOX);
    frame.srcdoc = html;
    oldFrame.replaceWith(frame);
    return frame;
  }

  window.PreviewFrame = { SANDBOX: SANDBOX, replace: replace };
})();
