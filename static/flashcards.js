"use strict";

const STORAGE_KEY = "law_flashcard_decks";

// ---- App state -------------------------------------------------------------
let extracted = null;     // { deck_name, chunks, num_chunks, word_count, pages, suggested }
let deck = null;          // active deck being studied { id, name, cards: [...] }
let queue = [];           // card refs for the current round
let pos = 0;              // position in the queue
let cancelGen = false;    // user asked to cancel generation
let genFinished = false;  // guard so we only enter study once per run

// ---- Tiny DOM helper -------------------------------------------------------
const $ = (id) => document.getElementById(id);
const show = (id) => $(id).classList.add("active");
const hide = (id) => $(id).classList.remove("active");
function switchView(id) {
  ["setup-view", "loading-view", "study-view", "done-view"].forEach(hide);
  show(id);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ===========================================================================
// SETUP: file upload + extraction
// ===========================================================================
const dropZone = $("drop-zone");
const pdfInput = $("pdf-input");

dropZone.addEventListener("click", () => pdfInput.click());
dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");
  if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});
pdfInput.addEventListener("change", () => { if (pdfInput.files.length) handleFile(pdfInput.files[0]); });

async function handleFile(file) {
  hideError();
  if (!file.name.toLowerCase().endsWith(".pdf")) {
    return setExtractStatus("Please choose a PDF file.", "bad");
  }
  $("file-meta").hidden = false;
  $("file-meta").textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
  dropZone.classList.add("has-file");
  $("drop-text").innerHTML = "PDF selected — <span class='link'>choose another</span>";
  setExtractStatus("Reading the PDF and pulling out the text…", "busy");

  const form = new FormData();
  form.append("pdf", file);
  try {
    const res = await fetch("/extract", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) {
      dropZone.classList.remove("has-file");
      return setExtractStatus(data.error || "Couldn't read that PDF.", "bad");
    }
    extracted = data;
    setExtractStatus(
      `Read ${data.pages} page${data.pages === 1 ? "" : "s"} · ~${data.word_count.toLocaleString()} words. Ready to build cards.`,
      "ok"
    );
    populateOptions(data);
  } catch (err) {
    setExtractStatus("Network error while reading the PDF. Please try again.", "bad");
  }
}

function setExtractStatus(msg, kind) {
  const el = $("extract-status");
  el.hidden = false;
  el.className = `extract-status ${kind}`;
  el.innerHTML = kind === "busy" ? `<span class="mini-spinner"></span> ${msg}` : msg;
}

function populateOptions(data) {
  $("options-card").hidden = false;
  $("generate-btn").hidden = false;
  $("deck-name").value = data.deck_name || "Untitled deck";
  $("card-count").value = data.suggested;
  $("suggest-chip").dataset.count = data.suggested;
  $("suggest-chip").textContent = `Suggested (${data.suggested})`;
  $("count-hint").textContent =
    `This chapter is ~${data.word_count.toLocaleString()} words. Suggested ${data.suggested} cards, but pick any number up to ${$("card-count").max}.`;
}

// Count controls
document.querySelectorAll(".counter .step").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = $("card-count");
    const max = parseInt(input.max, 10);
    let v = parseInt(input.value, 10) || 0;
    v += btn.dataset.action === "inc" ? 5 : -5;
    input.value = Math.max(1, Math.min(max, v));
  });
});
document.querySelectorAll(".quick-picks .chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const max = parseInt($("card-count").max, 10);
    $("card-count").value = Math.min(max, parseInt(chip.dataset.count, 10));
  });
});

// Difficulty segmented control
document.querySelectorAll("#difficulty .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#difficulty .seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
  });
});

// ===========================================================================
// GENERATION
// ===========================================================================
$("generate-btn").addEventListener("click", startGeneration);
$("cancel-btn").addEventListener("click", () => { cancelGen = true; });

function selectedTypes() {
  return Array.from(document.querySelectorAll(".type-box:checked")).map((b) => b.value);
}

// Spread the requested total across chunks in proportion to their length.
function planCounts(chunks, total) {
  const lengths = chunks.map((c) => c.length);
  const sum = lengths.reduce((a, b) => a + b, 0) || 1;
  const counts = lengths.map((len) => Math.max(1, Math.round((total * len) / sum)));
  // Reconcile rounding drift against the requested total.
  let diff = total - counts.reduce((a, b) => a + b, 0);
  let i = 0;
  while (diff !== 0 && counts.length) {
    const idx = i % counts.length;
    if (diff > 0) { counts[idx]++; diff--; }
    else if (counts[idx] > 1) { counts[idx]--; diff++; }
    i++;
    if (i > total + counts.length) break;
  }
  return counts;
}

async function startGeneration() {
  hideError();
  const types = selectedTypes();
  if (!types.length) return showError("Pick at least one card type.");
  const total = Math.max(1, Math.min(parseInt($("card-count").max, 10), parseInt($("card-count").value, 10) || 1));
  const name = $("deck-name").value.trim() || "Untitled deck";
  const difficulty = document.querySelector("#difficulty .seg-btn.active").dataset.value;

  cancelGen = false;
  genFinished = false;
  switchView("loading-view");
  $("loading-text").textContent = "Building your flashcards…";
  $("study-now-btn").hidden = true;
  $("gen-fill").style.width = "0%";

  const chunks = extracted.chunks;
  const counts = planCounts(chunks, total);

  deck = {
    id: "deck_" + Date.now(),
    name,
    createdAt: Date.now(),
    source: { pages: extracted.pages, words: extracted.word_count },
    cards: [],
  };

  for (let i = 0; i < chunks.length; i++) {
    if (cancelGen) break;
    $("loading-sub").textContent =
      `Section ${i + 1} of ${chunks.length} · ${deck.cards.length} cards so far`;
    try {
      const res = await fetch("/generate_batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chunk: chunks[i],
          deck_name: name,
          count: counts[i],
          types,
          difficulty,
        }),
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.cards)) {
        data.cards.forEach((c) => deck.cards.push({ ...c, status: null }));
      } else if (res.status === 429) {
        // Brief pause then retry this chunk once.
        await sleep(4000);
        i--;
        continue;
      }
    } catch (err) {
      // Skip a failed section rather than losing the whole run.
    }
    $("gen-fill").style.width = `${Math.round(((i + 1) / chunks.length) * 100)}%`;
    if (deck.cards.length > 0) {
      $("study-now-btn").hidden = false;
      $("study-now-btn").textContent = `Start studying now (${deck.cards.length} ready)`;
    }
  }

  if (!deck.cards.length) {
    switchView("setup-view");
    return showError("No cards could be generated. Check your API key is set, then try again.");
  }
  finishGeneration();
}

$("study-now-btn").addEventListener("click", () => {
  // Stop after the current section completes by flagging cancel; cards already
  // collected are kept. We simply jump into study with what we have.
  cancelGen = true;
  if (deck && deck.cards.length) finishGeneration();
});

function finishGeneration() {
  if (genFinished) return;
  genFinished = true;
  saveDeck(deck);
  startStudy(deck);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===========================================================================
// STUDY ENGINE
// ===========================================================================
const flashcard = $("flashcard");

function startStudy(d) {
  deck = d;
  buildTopicFilter();
  startRound("__all__");
  switchView("study-view");
  $("deck-title").textContent = deck.name;
}

function buildTopicFilter() {
  const topics = Array.from(new Set(deck.cards.map((c) => c.topic).filter(Boolean))).sort();
  const sel = $("topic-filter");
  sel.innerHTML = `<option value="__all__">All topics (${deck.cards.length} cards)</option>`;
  topics.forEach((t) => {
    const n = deck.cards.filter((c) => c.topic === t).length;
    const opt = document.createElement("option");
    opt.value = t;
    opt.textContent = `${t} (${n})`;
    sel.appendChild(opt);
  });
}

$("topic-filter").addEventListener("change", (e) => startRound(e.target.value));

function startRound(topic, onlyMissed = false) {
  let cards = topic === "__all__" ? deck.cards.slice() : deck.cards.filter((c) => c.topic === topic);
  if (onlyMissed) cards = cards.filter((c) => c.status === "again");
  queue = cards;
  pos = 0;
  renderCard();
}

function renderCard() {
  if (!queue.length) return finishRound();
  if (pos >= queue.length) return finishRound();
  const card = queue[pos];
  flashcard.classList.remove("flipped");
  $("rate-row").hidden = true;

  $("card-badge").textContent = card.type_label || "Card";
  $("card-front").textContent = card.front;
  $("card-back").textContent = card.back;

  const hintBtn = $("hint-btn"), hint = $("card-hint");
  hint.hidden = true;
  if (card.hint) {
    hintBtn.hidden = false;
    hint.textContent = "💡 " + card.hint;
  } else {
    hintBtn.hidden = true;
  }

  const mastered = deck.cards.filter((c) => c.status === "good").length;
  $("study-counter").textContent = `Card ${pos + 1} of ${queue.length}`;
  $("study-known").textContent = `${mastered} mastered`;
  $("study-fill").style.width = `${Math.round((pos / queue.length) * 100)}%`;
}

flashcard.addEventListener("click", (e) => {
  if (e.target.id === "hint-btn") return;
  flipCard();
});

$("hint-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  $("card-hint").hidden = false;
  $("hint-btn").hidden = true;
});

function flipCard() {
  flashcard.classList.toggle("flipped");
  if (flashcard.classList.contains("flipped")) $("rate-row").hidden = false;
}

$("good-btn").addEventListener("click", () => rate("good"));
$("again-btn").addEventListener("click", () => rate("again"));

function rate(verdict) {
  const card = queue[pos];
  card.status = verdict;
  if (verdict === "again") queue.push(card); // see it again later this round
  saveDeck(deck);
  pos++;
  renderCard();
}

$("next-btn").addEventListener("click", () => { if (pos < queue.length - 1) { pos++; renderCard(); } });
$("prev-btn").addEventListener("click", () => { if (pos > 0) { pos--; renderCard(); } });

$("shuffle-btn").addEventListener("click", () => {
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
  pos = 0;
  renderCard();
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (!$("study-view").classList.contains("active")) return;
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.code === "Space") { e.preventDefault(); flipCard(); }
  else if (e.code === "ArrowRight") { if (pos < queue.length - 1) { pos++; renderCard(); } }
  else if (e.code === "ArrowLeft") { if (pos > 0) { pos--; renderCard(); } }
  else if (flashcard.classList.contains("flipped")) {
    if (e.key === "1") rate("again");
    else if (e.key === "2") rate("good");
  }
});

function finishRound() {
  const total = queue.length || deck.cards.length;
  const mastered = deck.cards.filter((c) => c.status === "good").length;
  const missed = deck.cards.filter((c) => c.status === "again").length;
  $("done-known").textContent = mastered;
  $("done-total").textContent = deck.cards.length;
  $("done-msg").textContent = missed
    ? `${missed} card${missed === 1 ? "" : "s"} flagged to revisit. Spaced repetition works best when you come back to these.`
    : "Every card mastered. Come back tomorrow to reinforce it — repetition over days is what beats forgetting.";
  $("review-missed-btn").hidden = missed === 0;
  switchView("done-view");
}

$("review-missed-btn").addEventListener("click", () => {
  startRound("__all__", true);
  switchView("study-view");
});
$("restart-round-btn").addEventListener("click", () => {
  deck.cards.forEach((c) => (c.status = null));
  saveDeck(deck);
  $("topic-filter").value = "__all__";
  startRound("__all__");
  switchView("study-view");
});
$("done-back-btn").addEventListener("click", goToDecks);
$("back-btn").addEventListener("click", goToDecks);

function goToDecks() {
  switchView("setup-view");
  renderSavedDecks();
}

// ===========================================================================
// EXPORT (Anki-importable CSV)
// ===========================================================================
$("export-btn").addEventListener("click", () => {
  const esc = (s) => `"${String(s || "").replace(/"/g, '""')}"`;
  const rows = [["Front", "Back", "Hint", "Topic", "Type"].map(esc).join(",")];
  deck.cards.forEach((c) => {
    rows.push([c.front, c.back, c.hint, c.topic, c.type_label].map(esc).join(","));
  });
  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${deck.name.replace(/[^\w\- ]+/g, "").trim() || "flashcards"}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ===========================================================================
// PERSISTENCE (localStorage)
// ===========================================================================
function loadDecks() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; }
  catch { return []; }
}
function saveDeck(d) {
  const decks = loadDecks().filter((x) => x.id !== d.id);
  decks.unshift(d);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(decks)); } catch (e) {}
}
function deleteDeck(id) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(loadDecks().filter((d) => d.id !== id)));
  renderSavedDecks();
}

function renderSavedDecks() {
  const decks = loadDecks();
  const wrap = $("saved-decks"), list = $("saved-list");
  if (!decks.length) { wrap.hidden = true; return; }
  wrap.hidden = false;
  list.innerHTML = "";
  decks.forEach((d) => {
    const mastered = d.cards.filter((c) => c.status === "good").length;
    const item = document.createElement("div");
    item.className = "saved-item";
    item.innerHTML = `
      <div class="si-main">
        <div class="si-name"></div>
        <div class="si-sub">${d.cards.length} cards · ${mastered} mastered</div>
      </div>
      <button class="si-del" title="Delete deck">✕</button>`;
    item.querySelector(".si-name").textContent = d.name;
    item.querySelector(".si-main").addEventListener("click", () => startStudy(d));
    item.querySelector(".si-del").addEventListener("click", (e) => {
      e.stopPropagation();
      if (confirm(`Delete "${d.name}"?`)) deleteDeck(d.id);
    });
    list.appendChild(item);
  });
}

// ---- Error helpers ---------------------------------------------------------
function showError(msg) { const el = $("error-msg"); el.hidden = false; el.textContent = msg; }
function hideError() { $("error-msg").hidden = true; }

// ---- Init ------------------------------------------------------------------
renderSavedDecks();
