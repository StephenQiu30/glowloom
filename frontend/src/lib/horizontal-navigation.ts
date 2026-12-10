/** Bring an item into view without moving the page or any outer scroll container. */
export function revealHorizontalItem(viewport: HTMLElement, item: Element) {
  if (viewport.scrollWidth <= viewport.clientWidth) return;
  const bounds = viewport.getBoundingClientRect();
  const target = item.getBoundingClientRect();

  if (target.left < bounds.left)
    viewport.scrollLeft += target.left - bounds.left;
  else if (target.right > bounds.right)
    viewport.scrollLeft += target.right - bounds.right;
}
export function getHorizontalNavigationViewport(item: Element) {
  return item.closest("[data-horizontal-navigation-viewport]");
}
