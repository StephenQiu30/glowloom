import { layoutLine } from "@/lib/script-labels";

// Match the visible lines, never a different episode or a similarly named
// character. Markdown can split a sentence across several inline text nodes.
export function findPassage(body: HTMLElement, excerpt: string) {
  const needle = excerpt
    .split(/\r?\n/u)
    .map(layoutLine)
    .join("")
    .replace(/\s/gu, "");
  if (!needle) return;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const spans: { node: Text; start: number; indices: number[] }[] = [];
  let source = "";
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    // The knowledge dialog keeps the workspace aria-hidden while it closes.
    // Only exclusions inside this episode belong to the document being read.
    const excluded = node.parentElement?.closest(
      'button, [aria-hidden="true"], [hidden]',
    );
    if (excluded && body.contains(excluded)) continue;
    const start = source.length;
    const indices: number[] = [];
    for (let i = 0; i < node.length; i++) {
      const char = node.data[i]!;
      if (/\s/u.test(char)) continue;
      indices.push(i);
      source += char;
    }
    if (indices.length) spans.push({ node, start, indices });
  }
  const index = source.indexOf(needle);
  if (index < 0 || source.indexOf(needle, index + 1) >= 0) return;
  const end = index + needle.length - 1;
  const first = spans.findLast((s) => s.start <= index);
  const last = spans.findLast((s) => s.start <= end);
  if (!first || !last) return;
  const range = document.createRange();
  range.setStart(first.node, first.indices[index - first.start]!);
  range.setEnd(last.node, last.indices[end - last.start]! + 1);
  return range;
}

export function locatePassage(body: HTMLElement, range: Range) {
  const viewport = body.closest<HTMLElement>("[data-script-scroll]");
  const rect = range.getBoundingClientRect?.();
  if (viewport && rect)
    viewport.scrollTop +=
      rect.top -
      viewport.getBoundingClientRect().top -
      viewport.clientHeight / 3;
  const target =
    range.startContainer.parentElement?.closest<HTMLElement>(
      "p,h2,h3,h4,blockquote",
    ) ?? body;
  if (typeof Highlight === "function" && CSS.highlights) {
    const mark = new Highlight(range);
    const key = "studio-source";
    CSS.highlights.set(key, mark);
    return () => {
      if (CSS.highlights.get(key) === mark) CSS.highlights.delete(key);
    };
  }
  target.dataset.readerSource = "";
  return () => {
    delete target.dataset.readerSource;
  };
}

// Nearby chapters switch from plain text to formatted blocks on demand. Their
// height can change *above* the current sentence, as can wrapping on dock resize.
// Save a visual offset only until the reader scrolls or jumps somewhere else.
export function watchReadingPosition(
  root: HTMLElement,
  initial?: Range | HTMLElement,
) {
  const page = root.closest<HTMLElement>("[data-script-scroll]");
  if (!page || typeof ResizeObserver === "undefined") return;
  const viewport = page;
  let saved:
    | { node: Node; read: () => number; offset: number; scroll: number }
    | undefined;
  function capture(anchor?: Range | HTMLElement) {
    saved = undefined;
    if (viewport.scrollTop <= 0) return;
    const bounds = viewport.getBoundingClientRect();
    const target =
      anchor ??
      document
        .elementFromPoint?.(
          bounds.left + bounds.width / 2,
          bounds.top + Math.min(48, bounds.height / 3),
        )
        ?.closest("p,h2,h3,h4,li,blockquote,[data-reader-row]");
    if (!target?.getBoundingClientRect) return;
    const node = target instanceof Range ? target.startContainer : target;
    if (!root.contains(node)) return;
    const read = () =>
      target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    saved = { node, read, offset: read(), scroll: viewport.scrollTop };
  }
  function restore() {
    if (!saved || !root.contains(saved.node)) return capture();
    const current = viewport.scrollTop;
    if (saved.scroll !== current) {
      // Reflow above a deep link can shrink the whole document below the
      // previous scroll position. Chrome may fire scroll before resize.
      // Only compensate for a forced clamp, never for scrolling to the end.
      if (saved.scroll < current || !viewport.clientHeight) return capture();
      const end = viewport.scrollHeight - viewport.clientHeight;
      if (saved.scroll <= end || Math.abs(current - end) >= 1) return capture();
    }
    const change = saved.read() - saved.offset;
    if (Math.abs(change) >= 1) viewport.scrollTop += change;
    saved.scroll = viewport.scrollTop;
  }
  const scroll = () => {
    if (viewport.scrollTop !== saved?.scroll) restore();
  };
  const size = new ResizeObserver(restore);
  capture(initial);
  size.observe(root);
  // The project title above the reader also wraps on dock resize.
  const manuscript = viewport.firstElementChild;
  if (manuscript && manuscript !== root) size.observe(manuscript);
  size.observe(viewport);
  viewport.addEventListener("scroll", scroll);
  return () => {
    viewport.removeEventListener("scroll", scroll);
    size.disconnect();
  };
}
