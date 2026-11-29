(function exposeRulebookPagination(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.SkhovyshcheRulebookPagination = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createRulebookPaginationApi() {
  "use strict";

  // Presentation-only pagination. A canonical page is rendered into an offscreen probe that has the exact
  // size and styles of a real page; its body blocks are then distributed over as many physical leaves as
  // needed. Nothing is dropped or shrunk: blocks move whole, lists split at item boundaries, containers at
  // child boundaries and long text at word boundaries.

  const INLINE_TAGS = new Set(["A", "ABBR", "B", "BDI", "BR", "CITE", "CODE", "DFN", "EM", "I", "KBD", "MARK", "Q", "S", "SAMP", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U", "VAR", "WBR"]);
  const ATOM_TAGS = new Set(["BUTTON", "IMG", "HR", "INPUT", "SELECT", "TEXTAREA", "SVG", "CANVAS", "VIDEO", "AUDIO"]);
  const HEADING_TAGS = new Set(["H2", "H3", "H4"]);
  const KEEP_TOGETHER = ".rulebook-interactive-example, .rulebook-callout, .rulebook-changelog-entry, .rulebook-page-visual, .rulebook-template-accent, .rulebook-edition-grid > div";
  const LABEL_PLACEHOLDER = "Продовження 99/99";

  function tagOf(node) {
    return String(node?.tagName || "").toUpperCase();
  }

  function escapeText(value) {
    return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  }

  function isInlineOnly(element) {
    for (const child of element.children) {
      if (!INLINE_TAGS.has(tagOf(child)) || !isInlineOnly(child)) return false;
    }
    return true;
  }

  function countWords(node) {
    return (String(node?.textContent || "").match(/\S+/gu) || []).length;
  }

  // Find word boundaries across inline markup, then clone the corresponding character range.
  // In <strong>ціль</strong>, the comma belongs to the same word, not the next leaf.
  function sliceWords(source, from, to) {
    const doc = source.ownerDocument;
    const text = source.textContent;
    const words = [...text.matchAll(/\S+/gu)];
    const start = from === 0 ? 0 : (words[from]?.index ?? text.length);
    const end = words[to]?.index ?? text.length;
    let position = 0;
    function walk(node) {
      if (node.nodeType === 3) {
        const left = Math.max(0, start - position);
        const right = Math.min(node.nodeValue.length, end - position);
        const out = right > left ? node.nodeValue.slice(left, right) : "";
        position += node.nodeValue.length;
        return out ? doc.createTextNode(out) : null;
      }
      if (node.nodeType !== 1) return null;
      const clone = node.cloneNode(false);
      let any = false;
      for (const child of node.childNodes) {
        const piece = walk(child);
        if (piece) { clone.appendChild(piece); any = true; }
      }
      return any || (tagOf(node) === "BR" && position >= start && position < end) ? clone : null;
    }
    return walk(source);
  }

  function significantChildren(element) {
    return Array.from(element.childNodes).filter((node) => node.nodeType === 1 || (node.nodeType === 3 && node.nodeValue.trim()));
  }

  function wrapClone(node, children, offset) {
    const clone = node.cloneNode(false);
    clone.removeAttribute("id");
    if (tagOf(node) === "OL" && offset > 0) {
      const start = (Number.parseInt(node.getAttribute("start"), 10) || 1) + offset;
      clone.setAttribute("start", String(start));
      clone.style.counterReset = `rulebook-step ${start - 1}`;
    }
    for (const child of children) clone.appendChild(child);
    return clone;
  }

  // Describes how `node` can be cut: { n, words, slice(a, b) } or null for an unbreakable atom.
  function createSplitter(node) {
    if (!node || node.nodeType !== 1 || ATOM_TAGS.has(tagOf(node))) return null;
    if (isInlineOnly(node)) {
      const n = countWords(node);
      if (n < 2) return null;
      return {
        n,
        words: true,
        slice(from, to) {
          const piece = sliceWords(node, from, to);
          if (piece && from > 0) piece.setAttribute("data-fragment", "continued");
          return piece;
        }
      };
    }
    const kids = significantChildren(node);
    if (!kids.length) return null;
    if (kids.length === 1) {
      const inner = kids[0].nodeType === 1 ? createSplitter(kids[0]) : null;
      if (!inner) return null;
      return {
        n: inner.n,
        words: inner.words,
        slice: (from, to) => {
          const piece = inner.slice(from, to);
          return piece ? wrapClone(node, [piece], 0) : null;
        }
      };
    }
    return {
      n: kids.length,
      words: false,
      slice: (from, to) => wrapClone(node, kids.slice(from, to).map((kid) => kid.cloneNode(true)), from)
    };
  }

  function keepTogether(node) {
    return typeof node.matches === "function" && node.matches(KEEP_TOGETHER);
  }

  function injectLabel(headerHtml, text) {
    const span = `<span class="rulebook-continuation-label">${escapeText(text)}</span>`;
    if (headerHtml.includes('<div class="rulebook-page-meta">')) {
      return headerHtml.replace('<div class="rulebook-page-meta">', (match) => match + span);
    }
    return headerHtml.replace(/<\/header>\s*$/u, () => `${span}</header>`);
  }

  function continuationLabel(index, count) {
    return index === 0 ? `Частина 1/${count}` : `Продовження ${index + 1}/${count}`;
  }

  // Final markup of one leaf. `leafNumber` is the human (1-based) number printed in the footer.
  function assembleLeafHtml(result, index, leafNumber) {
    if (result.raw) return result.parts[index] ?? "";
    const header = result.parts.length > 1 ? injectLabel(result.headerHtml, continuationLabel(index, result.parts.length)) : result.headerHtml;
    const footer = result.footerHtml.replace(/<b>[^<]*<\/b>/u, () => `<b>${leafNumber}</b>`);
    return `${header}${result.bodyOpen}${result.parts[index] ?? ""}</div>${footer}`;
  }

  // Splits one rendered page. `probe` must be attached, visible to layout and sized like a real page.
  function paginateRenderedPage({ probe, html }) {
    probe.innerHTML = html;
    const header = probe.querySelector(".rulebook-page-header");
    const body = probe.querySelector(".rulebook-page-body");
    const footer = probe.querySelector(".rulebook-page-footer");
    if (!header || !body || !footer) {
      probe.replaceChildren();
      return { raw: true, parts: [html], overflow: [] };
    }
    const doc = probe.ownerDocument;
    const headerHtml = header.outerHTML;
    const footerHtml = footer.outerHTML;
    const shell = body.cloneNode(false).outerHTML;
    const bodyOpen = shell.slice(0, shell.length - "</div>".length);

    // Reserve room for the longest continuation label so the real label never causes overflow.
    const label = doc.createElement("span");
    label.className = "rulebook-continuation-label";
    label.textContent = LABEL_PLACEHOLDER;
    const meta = header.querySelector(".rulebook-page-meta");
    if (meta) meta.prepend(label); else header.append(label);

    const fits = () => probe.scrollHeight <= probe.clientHeight + 1;
    const blocks = Array.from(body.children);
    const leaves = [];
    const overflow = [];
    let forced = false;
    body.replaceChildren(...blocks);
    if (fits()) {
      const parts = [body.innerHTML];
      probe.replaceChildren();
      return { raw: false, parts, overflow, headerHtml, footerHtml, bodyOpen };
    }
    body.replaceChildren();

    const contentChildren = () => Array.from(body.children).filter((child) => !child.classList.contains("rulebook-filter-note"));

    function flush(carryHeading = true) {
      const content = contentChildren();
      let carried = null;
      const last = content.at(-1);
      if (carryHeading && content.length > 1 && last === body.lastElementChild && HEADING_TAGS.has(tagOf(last))) {
        carried = last;
        last.remove();
      }
      if (body.childNodes.length) {
        if (forced) overflow.push(leaves.length);
        leaves.push(body.innerHTML);
      }
      forced = false;
      body.replaceChildren();
      if (carried) body.append(carried);
    }

    function prefixFits(candidate) {
      if (!candidate) return true;
      body.append(candidate);
      const ok = fits();
      candidate.remove();
      return ok;
    }

    function longestPrefix(splitter) {
      let low = 0;
      let high = splitter.n - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (prefixFits(splitter.slice(0, mid))) low = mid; else high = mid - 1;
      }
      return low;
    }

    function emit(start) {
      let node = start;
      let guard = 0;
      while (node) {
        if (++guard > 5000) { body.append(node); forced = true; return; }
        body.append(node);
        if (fits()) return;
        node.remove();
        const splitter = createSplitter(node);
        const content = contentChildren();
        const headingOnly = content.length === 1 && HEADING_TAGS.has(tagOf(content[0]));
        // A demo is one working unit: never separate its controls from its output.
        if (node.matches?.(".rulebook-interactive-example")) {
          if (content.length) { flush(false); continue; }
          if (!node.classList.contains("rulebook-example-compact")) {
            node.classList.add("rulebook-example-compact");
            continue;
          }
          const launcher = doc.createElement("button");
          launcher.type = "button";
          launcher.className = "rulebook-example-launch";
          launcher.dataset.rulebookExampleOpen = probe.dataset.pageId;
          launcher.textContent = `Спробувати приклад: ${node.querySelector("h4")?.textContent || "вправа"}`;
          node = launcher;
          continue;
        }
        if (content.length && !headingOnly && (!splitter || keepTogether(node))) {
          flush();
          continue;
        }
        if (!splitter) {
          if (content.length) { flush(false); continue; }
          body.append(node);
          forced = true;
          return;
        }
        let count = longestPrefix(splitter);
        if (count === 0) {
          if (content.length) { flush(false); continue; }
          if (!splitter.words) {
            const first = splitter.slice(0, 1);
            if (first) emit(first);
            node = splitter.slice(1, splitter.n);
            continue;
          }
          count = 1;
          forced = true;
        }
        const head = splitter.slice(0, count);
        const rest = splitter.slice(count, splitter.n);
        if (head) body.append(head);
        flush(false);
        node = rest;
      }
    }

    for (const block of blocks) emit(block);
    flush(false);
    if (!leaves.length) leaves.push("");
    probe.replaceChildren();
    return { raw: false, parts: leaves, overflow, headerHtml, footerHtml, bodyOpen };
  }

  // Physical leaf model, shaped like the canonical book model so layout/page-turn can use it unchanged.
  function createLeafBook(entries) {
    const leaves = entries.map((entry, number) => {
      const { render, ...rest } = entry;
      const html = typeof render === "function" ? render(number + 1) : entry.html;
      return Object.freeze({ ...rest, html, id: `leaf-${number}`, number });
    });
    const byId = new Map(leaves.map((leaf) => [leaf.id, leaf]));
    const bySource = new Map();
    for (const leaf of leaves) {
      if (leaf.kind === "blank") continue;
      if (!bySource.has(leaf.sourcePageId)) bySource.set(leaf.sourcePageId, []);
      bySource.get(leaf.sourcePageId).push(leaf);
    }
    const count = leaves.length;

    function getPage(target) {
      if (typeof target === "string") return byId.get(target) || bySource.get(target)?.[0] || null;
      if (Number.isInteger(target)) return leaves[Math.min(count - 1, Math.max(0, target))] || null;
      return null;
    }

    function getSpread(target) {
      const leaf = getPage(target);
      if (!leaf) return null;
      const left = leaf.number - (leaf.number % 2);
      const right = left + 1;
      if (right >= count) return null;
      return { id: `leaf-spread-${left / 2}`, left, right, kind: left === 0 ? "cover" : "standard" };
    }

    function leavesOf(pageId) {
      return bySource.get(pageId) || [];
    }

    function firstLeafOf(pageId) {
      return leavesOf(pageId)[0] || null;
    }

    // Approximate reading position: fraction 0..1 of the source page already read.
    function leafAt(pageId, fraction = 0) {
      const list = leavesOf(pageId);
      if (!list.length) return null;
      const ratio = Math.min(0.999999, Math.max(0, Number(fraction) || 0));
      return list[Math.min(list.length - 1, Math.floor(ratio * list.length + 1e-9))];
    }

    return Object.freeze({ pages: leaves, pageCount: count, getPage, getSpread, leavesOf, firstLeafOf, leafAt });
  }

  return Object.freeze({
    LABEL_PLACEHOLDER,
    assembleLeafHtml,
    continuationLabel,
    countWords,
    createLeafBook,
    createSplitter,
    paginateRenderedPage,
    sliceWords
  });
});
