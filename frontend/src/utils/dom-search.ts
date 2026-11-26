const SEARCH_HIGHLIGHT_NAME = "theia-search";
const SEARCH_ACTIVE_HIGHLIGHT_NAME = "theia-search-active";

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

/**
 * Walks all text nodes under `rootEl` and returns DOM Ranges for every match of `query`.
 * Works across inline tags (e.g. <em>, <strong>, <span>) without mutating the DOM.
 */
export function findTextRangesInElement(
  rootEl: HTMLElement | null,
  query: string,
  matchCase = false,
): Range[] {
  if (!rootEl) return [];
  const trimmed = query;
  if (!trimmed.trim()) return [];

  const doc = rootEl.ownerDocument;
  const walker = doc.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let fullText = "";

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue ?? "";
    if (val.length > 0) {
      const start = fullText.length;
      fullText += val;
      segments.push({ node: textNode, start, end: fullText.length });
    }
    current = walker.nextNode();
  }

  if (segments.length === 0) return [];

  const haystack = matchCase ? fullText : fullText.toLowerCase();
  const needle = matchCase ? trimmed : trimmed.toLowerCase();
  const needleLen = needle.length;
  if (needleLen === 0) return [];

  const ranges: Range[] = [];
  let segIdx = 0;
  let matchPos = haystack.indexOf(needle, 0);

  while (matchPos !== -1) {
    const matchEnd = matchPos + needleLen;
    while (segIdx < segments.length && segments[segIdx].end <= matchPos) {
      segIdx++;
    }
    if (segIdx >= segments.length) break;

    const startSeg = segments[segIdx];
    let endSegIdx = segIdx;
    while (endSegIdx < segments.length && segments[endSegIdx].end < matchEnd) {
      endSegIdx++;
    }
    if (endSegIdx >= segments.length) break;
    const endSeg = segments[endSegIdx];

    try {
      const range = doc.createRange();
      range.setStart(startSeg.node, matchPos - startSeg.start);
      range.setEnd(endSeg.node, matchEnd - endSeg.start);
      ranges.push(range);
    } catch {
      // Skip malformed range offsets if DOM changed mid-scan
    }

    matchPos = haystack.indexOf(needle, matchPos + needleLen);
  }

  return ranges;
}

/**
 * Highlights matches using the Chromium CSS Custom Highlight API without mutating the DOM.
 */
export function applyDomSearchHighlights(ranges: Range[], activeIndex: number): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") {
    return;
  }

  const registry = CSS.highlights;
  registry.delete(SEARCH_HIGHLIGHT_NAME);
  registry.delete(SEARCH_ACTIVE_HIGHLIGHT_NAME);

  if (ranges.length === 0) return;

  const passiveRanges: Range[] = [];
  let activeRange: Range | null = null;
  for (let i = 0; i < ranges.length; i++) {
    if (i === activeIndex) {
      activeRange = ranges[i];
    } else {
      passiveRanges.push(ranges[i]);
    }
  }

  if (passiveRanges.length > 0) {
    registry.set(SEARCH_HIGHLIGHT_NAME, new Highlight(...passiveRanges));
  }
  if (activeRange) {
    registry.set(SEARCH_ACTIVE_HIGHLIGHT_NAME, new Highlight(activeRange));
  }
}

export function clearDomSearchHighlights(): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  CSS.highlights.delete(SEARCH_HIGHLIGHT_NAME);
  CSS.highlights.delete(SEARCH_ACTIVE_HIGHLIGHT_NAME);
}

/**
 * Smoothly scrolls `container` so `range` sits near the vertical center of the reading stage.
 */
export function scrollRangeIntoContainer(range: Range, container: HTMLElement | null): void {
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;

  if (!container) {
    range.startContainer.parentElement?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  const containerRect = container.getBoundingClientRect();
  const offsetTop = rect.top - containerRect.top + container.scrollTop;
  const targetTop = Math.max(0, offsetTop - container.clientHeight * 0.42);
  container.scrollTo({ top: targetTop, behavior: "smooth" });
}
