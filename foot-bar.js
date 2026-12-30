/*
 * Bars pinned to the foot of the screen stay there (Jim's phone, 2026-12-30: on Outgoing the tab bar
 * sat ~200px up, with the page showing below it).
 *
 * Why: after its keyboard closes, an iPhone can leave the visible area shifted (visualViewport.offsetTop
 * stays above 0; WebKit bug 297779, iOS 26) or the installed app's page short. Anything `position: fixed;
 * bottom: 0` is then drawn that far up, until the page is reloaded. CSS cannot see it, so this measures
 * it: an invisible mark pinned to the foot, against where the screen's foot really is. The difference is
 * --foot-gap on <html>, and every pinned bar sits that much lower (ops.css, dash-search.css). It is 0 on
 * a phone that behaves, so nothing changes there. Loaded by every page; a new pinned bar uses --foot-gap
 * (or --ops-lift, which includes it).
 */
(() => {
  if (typeof window === "undefined" || !window.visualViewport || !document.body) return;
  const vv = window.visualViewport, root = document.documentElement;
  const mark = document.createElement("div");
  mark.setAttribute("aria-hidden", "true");
  mark.style.cssText = "position:fixed;bottom:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none";
  document.body.appendChild(mark);
  // The installed app has no browser bars, so its full height is known: the tallest seen at this width.
  // In a browser the height changes with its toolbar, so there only the shift counts.
  const app = window.navigator.standalone === true ||
    !!(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  const typing = el => !!(el && el.matches && el.matches("textarea, select, input, iframe, [contenteditable='true']"));
  let gap = 0, width = 0, tallest = 0, wait = null, frame = 0;

  function measure() {
    if (window.innerWidth !== width) { width = window.innerWidth; tallest = 0; }
    tallest = Math.max(tallest, vv.height);
    // A box taken off the page while in use gives no focusout: the bar would stay hidden.
    if (!typing(document.activeElement)) root.classList.remove("ops-typing", "dash-typing");
    let next = 0;
    // Zoomed in with two fingers, a pinned bar belongs to the page, not the glass: leave it.
    if (Math.abs(vv.scale - 1) < 0.01) {
      const full = app && !typing(document.activeElement) ? tallest : vv.height;
      next = Math.round(vv.offsetTop + full - mark.getBoundingClientRect().bottom);
      if (next < 2 || next > tallest) next = 0;
    }
    if (next === gap) return;
    gap = next;
    if (gap) root.style.setProperty("--foot-gap", `${gap}px`); else root.style.removeProperty("--foot-gap");
  }
  /** Once things stop moving; at once while a gap is being corrected, so the bar never lags the phone. */
  function soon() {
    if (gap && !frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    clearTimeout(wait);
    wait = setTimeout(measure, 150);
  }
  vv.addEventListener("resize", soon);
  vv.addEventListener("scroll", soon);
  window.addEventListener("scroll", soon, { passive: true });
  window.addEventListener("resize", soon);
  window.addEventListener("pageshow", soon);
  document.addEventListener("visibilitychange", soon);
  // The keyboard takes about a third of a second to go, and may end without an event.
  document.addEventListener("focusout", () => { soon(); setTimeout(measure, 700); });
  // A tap that redraws the page can take the box in use with it: no focusout then.
  document.addEventListener("click", () => setTimeout(measure, 700));
  measure();
})();
