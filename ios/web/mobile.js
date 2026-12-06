// Touch behaviour for the Android app: pinch zoom, selection toolbar, back button
export function initMobile({ tab, goHome, closeSidebar, showSelectionBar, hideSelectionBar, setTool, toolNow, applyMarkup, selectionExists, closeApp }) {
  const views = document.getElementById('views');

  /* dragging a markup item must move it, not scroll the page */
  views.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1 && toolNow() === 'select' && e.target.closest('.annot:not(.annot-highlight, .annot-underline, .annot-strikeout, .annot-squiggly), .sel-box, .sel-handle')) e.preventDefault();
  }, { passive: false });

  /* two fingers: zoom and pan, even while a drawing tool is active */
  let pinch = null;
  const mid = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
  const gap = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const move = (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    e.stopPropagation();
    const viewer = tab().viewer, now = mid(e.touches), ratio = gap(e.touches) / pinch.gap;
    viewer.el.scrollLeft -= now.x - pinch.last.x;
    viewer.el.scrollTop -= now.y - pinch.last.y;
    pinch.last = now;
    if (Math.abs(ratio - 1) > 0.03 || pinch.zooming) { pinch.zooming = true; viewer.setScale(pinch.scale * ratio, false, now); }
  };
  const end = (e) => {
    if (!pinch || e.touches.length >= 2) return;
    for (const node of pinch.nodes) { node.removeEventListener('touchmove', move); node.removeEventListener('touchend', end); node.removeEventListener('touchcancel', end); }
    pinch = null;
  };
  views.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2 || pinch || !tab()) return;
    // Listen on the touched elements themselves: they may be redrawn mid-gesture, and detached nodes no longer bubble
    const nodes = [...new Set([...e.touches].map((t) => t.target))];
    pinch = { gap: gap(e.touches), scale: tab().viewer.scale, last: mid(e.touches), nodes };
    for (const node of nodes) { node.addEventListener('touchmove', move, { passive: false }); node.addEventListener('touchend', end); node.addEventListener('touchcancel', end); }
    dispatchEvent(new PointerEvent('pointercancel')); // abandon the stroke the first finger began
  }, { passive: true });

  /* long-press selection: show the markup bar once the handles stop moving */
  let timer, range = null, touching = false;
  const settle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (touching || !tab()) return;
      if (selectionExists()) {
        range = getSelection().getRangeAt(0).cloneRange();
        if (['highlight', 'underline', 'strikeout', 'squiggly'].includes(toolNow())) applyMarkup();
        else showSelectionBar(innerWidth / 2, innerHeight);
      } else if (!document.querySelector('.selbar:active')) hideSelectionBar();
    }, 450);
  };
  document.addEventListener('selectionchange', settle);
  addEventListener('touchstart', () => { touching = true; }, { passive: true, capture: true });
  addEventListener('touchend', () => { touching = false; settle(); }, { passive: true, capture: true });
  addEventListener('touchcancel', () => { touching = false; settle(); }, { passive: true, capture: true });
  // tapping a button must not lose the selection it is meant to act on
  addEventListener('click', (e) => {
    if (e.target.closest?.('.selbar') && getSelection().isCollapsed && range) { getSelection().removeAllRanges(); getSelection().addRange(range); }
  }, true);

  /* pick a thumbnail, bookmark or heading: close the drawer */
  document.getElementById('side-body').addEventListener('click', (e) => {
    if (e.target.closest('.thumb, .outline-link, .side-row > button:not(.tbtn)')) setTimeout(closeSidebar, 60);
  });
  views.addEventListener('pointerdown', () => { if (!document.getElementById('sidebar').hidden) closeSidebar(); });

  /* the Android back button steps out of whatever is open */
  window.host.on('back', () => {
    const press = (el) => el && (el.click(), true);
    const key = (name) => dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    if (document.querySelector('.present')) return key('Escape');
    if (document.querySelector('.menu')) return document.getElementById('menu-root').replaceChildren();
    if (document.querySelector('.palette')) return document.querySelector('.palette').closest('.veil').remove();
    const sheet = document.querySelector('.sheet');
    const dialog = [...document.querySelectorAll('.veil')].pop();
    if (dialog) return dialog.querySelector('.alo-dialog .btn') ? (dialog.querySelector('input') ? key('Escape') : press(dialog.querySelector('.dialog-actions .btn'))) : null;
    if (sheet) return press([...sheet.querySelectorAll('footer .btn')][0]);
    if (document.querySelector('.selbar')) { getSelection().removeAllRanges(); return hideSelectionBar(); }
    if (!document.getElementById('findbar').hidden) return press(document.querySelector('#findbar [title=Close]'));
    if (!document.getElementById('sidebar').hidden && tab()) return closeSidebar();
    if (document.body.classList.contains('focus')) return document.body.classList.remove('focus');
    if (toolNow() !== 'select') return setTool('select');
    if (tab()) return goHome();
    closeApp();
  });

  /* iPad has no Back button: a cross appears in focus mode and in presentations */
  if (window.host.ipad) {
    const chip = document.createElement('button');
    chip.id = 'exit-chip'; chip.type = 'button'; chip.hidden = true; chip.setAttribute('aria-label', 'Exit'); chip.textContent = '×';
    chip.addEventListener('click', (e) => { e.stopPropagation(); window.__alo.emit('back'); });
    document.body.append(chip);
    const sync = () => { chip.hidden = !(document.body.classList.contains('focus') || document.querySelector('.present')); };
    new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'], childList: true });
  }
}
