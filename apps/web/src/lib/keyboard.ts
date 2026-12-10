// The on-screen keyboard. Chrome and Firefox on Android shrink the page for it (interactive-widget in index.html);
// iOS and older browsers lay it over the page. Both cases end up the same here:
//   --kb       how many pixels of the page the keyboard covers (0 when the page was shrunk instead)
//   .kb-open   on <html> while the keyboard is up: the tab bar hides and the study screen gets compact

const MIN_KEYBOARD = 150;
const TEXT_INPUTS = /^(text|search|url|tel|email|password|number)$/;

const isTextField = (el: Element | null) =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.test(el.type) && !el.readOnly) || (el instanceof HTMLElement && el.isContentEditable);

export function watchKeyboard() {
  const vv = window.visualViewport;
  if (!vv || !window.matchMedia("(pointer: coarse)").matches) return;
  const root = document.documentElement;
  // the tallest the page has been at this width: what is missing from it is the keyboard
  let width = 0, full = 0;

  const update = () => {
    if (vv.scale > 1.01) return; // pinch zoom also shrinks the visible part
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      full = 0;
    }
    full = Math.max(full, window.innerHeight, vv.height);
    const open = full - vv.height > MIN_KEYBOARD && (root.classList.contains("kb-open") || isTextField(document.activeElement));
    const covered = open ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    root.classList.toggle("kb-open", open);
    root.style.setProperty("--kb", `${covered}px`);
  };
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  document.addEventListener("focusin", update);
  update();
}
