/**
 * Keeps `data-keys` on an element while the keyboard is in it and the window is in front. Use it in
 * place of `:focus-within` on a parent: when the window loses the keyboard and gets it back (another
 * desktop, another app), WebKit does not work out the style of the parents again, and what was hidden
 * stays hidden until the page reloads.
 */
export function markKeysInside(el: HTMLElement): () => void {
  const look = () => void el.toggleAttribute("data-keys", document.hasFocus() && el.contains(document.activeElement));
  // The focus events of everything inside pass here too, and the window's own.
  const capture = { capture: true };
  window.addEventListener("focus", look, capture);
  window.addEventListener("blur", look, capture);
  look();
  return () => {
    window.removeEventListener("focus", look, capture);
    window.removeEventListener("blur", look, capture);
    el.removeAttribute("data-keys");
  };
}
