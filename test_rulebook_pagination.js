"use strict";

const assert = require("node:assert/strict");
const pagination = require("./public/rulebook/page-pagination");
const { createTurnPlan } = require("./public/rulebook/page-turn");

// Small text tree for testing semantic cuts without substituting browser geometry.
const doc = { createTextNode: (text) => new TextNode(text) };
class TextNode {
  constructor(text) { this.nodeType = 3; this.nodeValue = text; this.ownerDocument = doc; }
  get textContent() { return this.nodeValue; }
  cloneNode() { return new TextNode(this.nodeValue); }
}
class Element {
  constructor(tag, ...children) {
    this.nodeType = 1; this.tagName = tag; this.ownerDocument = doc;
    this.childNodes = []; this.attributes = {}; this.style = {};
    children.forEach((child) => this.appendChild(typeof child === "string" ? new TextNode(child) : child));
  }
  get children() { return this.childNodes.filter((node) => node.nodeType === 1); }
  get textContent() { return this.childNodes.map((node) => node.textContent).join(""); }
  appendChild(node) { this.childNodes.push(node); return node; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  cloneNode(deep) {
    const clone = new Element(this.tagName);
    clone.attributes = { ...this.attributes };
    if (deep) this.childNodes.forEach((node) => clone.appendChild(node.cloneNode(true)));
    return clone;
  }
}

const paragraph = new Element("P", "Виберіть ", new Element("STRONG", "ціль"), ", підтвердьте голос.");
assert.equal(pagination.countWords(paragraph), 4, "Punctuation after inline markup belongs to the same word");
const first = pagination.sliceWords(paragraph, 0, 2);
const last = pagination.sliceWords(paragraph, 2, 4);
assert.equal(first.textContent.trim(), "Виберіть ціль,");
assert.equal(last.textContent.trim(), "підтвердьте голос.");
assert.equal((first.textContent + last.textContent).replace(/\s+/gu, " ").trim(), paragraph.textContent);
assert.equal(first.children[0].tagName, "STRONG", "Inline emphasis survives a page boundary");

const list = new Element("OL", new Element("LI", "Один"), new Element("LI", "Два"), new Element("LI", "Три"));
list.setAttribute("start", "3");
const continued = pagination.createSplitter(list).slice(1, 3);
assert.equal(continued.getAttribute("start"), "4");
assert.equal(continued.textContent, "ДваТри");
assert.equal(pagination.createSplitter(new Element("BUTTON", "Підтвердити голос")), null);

const entries = [
  { sourcePageId: "cover", part: 0, parts: 1, html: "cover" },
  ...Array.from({ length: 3 }, (_, part) => ({ sourcePageId: "round", part, parts: 3, html: `part ${part}` })),
  { sourcePageId: "faq", part: 0, parts: 1, html: "faq" },
  { sourcePageId: "back", part: 0, parts: 1, html: "back" }
];
const model = pagination.createLeafBook(entries);
assert.equal(model.pageCount, 6);
assert.equal(model.getPage("round").number, 1, "Canonical jumps land on the first fragment");
assert.equal(model.firstLeafOf("faq").number, 4);
assert.equal(model.leafAt("round", 2 / 3).number, 3, "Resize can preserve approximate reading position");
assert.equal(model.getPage("missing"), null);
for (const visiblePages of [1, 2]) {
  const layout = { visiblePages, turnStep: visiblePages };
  const visited = [];
  let current = 0;
  for (let step = 0; step < 10; step++) {
    const plan = createTurnPlan(model, current, "forward", layout);
    visited.push(...plan.before);
    if (!plan.moved) break;
    current = plan.target.number;
  }
  assert.deepEqual([...new Set(visited)], [0, 1, 2, 3, 4, 5], "Turning cannot skip continuation leaves");
  const reverse = [];
  for (let step = 0; step < 10; step++) {
    const plan = createTurnPlan(model, current, "backward", layout);
    reverse.push(...plan.before);
    if (!plan.moved) break;
    current = plan.target.number;
  }
  assert.deepEqual([...new Set(reverse)].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
}

const markup = pagination.assembleLeafHtml({
  headerHtml: '<header><div class="rulebook-page-meta"></div></header>',
  footerHtml: '<footer><b>11</b></footer>', bodyOpen: '<div class="rulebook-page-body">',
  parts: ["перша", "друга"]
}, 1, 17);
assert(markup.includes("Продовження 2/2"));
assert(markup.includes("<b>17</b>"));
assert(markup.includes("друга"));
console.log("Rulebook: semantic text cuts, stable canonical links and complete forward/backward leaf navigation passed.");
