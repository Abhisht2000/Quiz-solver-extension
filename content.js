/**
 * ============================================================
 *  Quiz Auto-Solver — content.js
 *  Core automation engine injected into every page.
 *  Architecture: Detect → Extract → Decide → Act → Loop
 * ============================================================
 */

// ─── CONFIGURATION ───────────────────────────────────────────
const CONFIG = {
  // Delays (ms) between individual actions for stability
  DELAY_BEFORE_SELECT:  600,
  DELAY_BEFORE_SUBMIT: 1000,
  DELAY_BEFORE_NEXT:   1500,
  DELAY_AFTER_NEXT:    2000,

  // How many ms to wait for DOM changes after clicking Submit/Next
  MUTATION_TIMEOUT:    5000,

  // Minimum element dimensions to be considered "visible"
  MIN_WIDTH:  20,
  MIN_HEIGHT: 15,

  // Maximum questions to solve in one run (safety cap)
  MAX_QUESTIONS: 200,

  // GPT API config — set your key via the popup
  GPT_ENABLED:   false,
  GPT_API_KEY:   "",
  GPT_MODEL:     "gpt-4o-mini",
  GPT_MAX_TOKENS: 50,
};

// ─── UTILITY HELPERS ─────────────────────────────────────────

/** Sleep for `ms` milliseconds */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Log with extension prefix */
const log  = (...args) => console.log( "[QuizSolver]", ...args);
const warn = (...args) => console.warn( "[QuizSolver]", ...args);
const err  = (...args) => console.error("[QuizSolver]", ...args);

/**
 * Returns true if `el` is visible and large enough to be a real UI element.
 */
function isVisible(el) {
  if (!el) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= CONFIG.MIN_WIDTH && rect.height >= CONFIG.MIN_HEIGHT;
}

/**
 * Get clean innerText — strips extra whitespace and newlines.
 */
function cleanText(el) {
  if (!el) return "";
  return el.innerText?.replace(/\s+/g, " ").trim() ?? "";
}

/**
 * Dispatch a real mouse-click event on an element (more reliable than .click()).
 */
function simulateClick(el) {
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  el.dispatchEvent(new MouseEvent("mouseup",   { bubbles: true }));
  el.dispatchEvent(new MouseEvent("click",     { bubbles: true }));
}

/**
 * Wait for the DOM to change (new question loaded) OR for `ms` to elapse.
 * Uses MutationObserver on document.body.
 */
function waitForDOMChange(ms = CONFIG.MUTATION_TIMEOUT) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { observer.disconnect(); resolve("timeout"); }, ms);
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      observer.disconnect();
      resolve("changed");
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

// ─── QUESTION DETECTOR ───────────────────────────────────────

/**
 * STRATEGY 1 — Semantic selectors for common quiz platforms.
 * Returns the question container element or null.
 */
const QUESTION_SELECTORS = [
  // Generic semantic roles
  '[role="heading"]',
  // Common quiz platform class patterns
  ".question", ".quiz-question", ".question-text", ".question-title",
  ".question-body", ".questionText", ".q-text", ".stem",
  // Data-attribute patterns
  '[data-question]', '[data-testid*="question"]', '[data-cy*="question"]',
  // Heading tags inside quiz wrappers
  ".quiz h2", ".quiz h3", ".test h2", ".test h3",
  ".assessment h2", ".assessment h3",
  // Fallback: any paragraph that looks like a question
  "p",
];

/**
 * Find the best candidate element containing the question text.
 * Scores candidates by heuristics (ends with "?", keywords, position).
 */
function detectQuestion() {
  for (const sel of QUESTION_SELECTORS) {
    const candidates = Array.from(document.querySelectorAll(sel)).filter(isVisible);
    for (const el of candidates) {
      const text = cleanText(el);
      if (text.length > 10 && looksLikeQuestion(text)) {
        log("Question detected via selector:", sel, "→", text.slice(0, 80));
        return { element: el, text };
      }
    }
  }

  // Last resort: scan all text nodes for a sentence ending in "?"
  const allText = Array.from(document.querySelectorAll("p, span, div, h1, h2, h3, h4, li"))
    .filter(isVisible)
    .map((el) => ({ el, text: cleanText(el) }))
    .filter(({ text }) => text.endsWith("?") && text.length > 15);

  if (allText.length) {
    const { el, text } = allText[0];
    log("Question detected via text scan:", text.slice(0, 80));
    return { element: el, text };
  }

  return null;
}

function looksLikeQuestion(text) {
  if (text.endsWith("?")) return true;
  const lower = text.toLowerCase();
  const questionKeywords = ["which", "what", "who", "where", "when", "how", "why",
                            "select", "choose", "identify", "which of the", "all of the",
                            "true or false", "correct answer"];
  return questionKeywords.some((kw) => lower.includes(kw));
}

// ─── OPTION DETECTOR ─────────────────────────────────────────

/**
 * Ordered list of strategies to extract answer options from the DOM.
 * Returns an array of { element, text, inputEl } objects.
 */
function detectOptions() {
  let options = [];

  // Strategy A: radio inputs (most reliable for standard quizzes)
  options = extractRadioOptions();
  if (options.length >= 2) { log("Options via radio inputs:", options.map(o=>o.text)); return options; }

  // Strategy B: checkbox inputs
  options = extractCheckboxOptions();
  if (options.length >= 2) { log("Options via checkboxes:", options.map(o=>o.text)); return options; }

  // Strategy C: <li> items inside a list that follows the question
  options = extractListOptions();
  if (options.length >= 2) { log("Options via <li> list:", options.map(o=>o.text)); return options; }

  // Strategy D: clickable divs/spans with ARIA roles
  options = extractAriaOptions();
  if (options.length >= 2) { log("Options via ARIA roles:", options.map(o=>o.text)); return options; }

  // Strategy E: elements with common option class names
  options = extractClassOptions();
  if (options.length >= 2) { log("Options via class names:", options.map(o=>o.text)); return options; }

  // Strategy F: buttons that aren't submit/next
  options = extractButtonOptions();
  if (options.length >= 2) { log("Options via buttons:", options.map(o=>o.text)); return options; }

  warn("Could not detect options — page structure unrecognized.");
  return [];
}

/** Extract label-wrapped radio buttons */
function extractRadioOptions() {
  const inputs = Array.from(document.querySelectorAll('input[type="radio"]')).filter(isVisible);
  if (!inputs.length) {
    // Also try hidden radios whose labels are visible
    const hiddenRadios = Array.from(document.querySelectorAll('input[type="radio"]'));
    return hiddenRadios.map((input) => {
      const label = findLabelFor(input);
      if (!label || !isVisible(label)) return null;
      return { element: label, text: cleanText(label), inputEl: input };
    }).filter(Boolean);
  }
  return inputs.map((input) => {
    const label = findLabelFor(input);
    const clickTarget = label || input;
    return { element: clickTarget, text: cleanText(clickTarget) || input.value, inputEl: input };
  }).filter(o => o.text.length > 0);
}

/** Extract label-wrapped checkboxes */
function extractCheckboxOptions() {
  const inputs = Array.from(document.querySelectorAll('input[type="checkbox"]')).filter(isVisible);
  if (!inputs.length) return [];
  return inputs.map((input) => {
    const label = findLabelFor(input);
    const clickTarget = label || input;
    return { element: clickTarget, text: cleanText(clickTarget) || input.value, inputEl: input };
  }).filter(o => o.text.length > 0);
}

/** Find the <label> associated with an input */
function findLabelFor(input) {
  // 1. <label for="id">
  if (input.id) {
    const label = document.querySelector(`label[for="${input.id}"]`);
    if (label) return label;
  }
  // 2. Wrapping <label>
  const parent = input.closest("label");
  if (parent) return parent;
  // 3. Sibling label
  const sib = input.nextElementSibling;
  if (sib && sib.tagName === "LABEL") return sib;
  // 4. Parent container
  return input.parentElement;
}

/** Extract options from ordered/unordered lists */
function extractListOptions() {
  const lists = Array.from(document.querySelectorAll("ul, ol")).filter(isVisible);
  for (const list of lists) {
    const items = Array.from(list.querySelectorAll("li")).filter(isVisible);
    if (items.length >= 2 && items.length <= 10) {
      const mapped = items.map((li) => ({
        element: li,
        text: cleanText(li),
        inputEl: li.querySelector('input[type="radio"], input[type="checkbox"]') || null,
      })).filter(o => o.text.length > 1);
      if (mapped.length >= 2) return mapped;
    }
  }
  return [];
}

/** Extract clickable elements with ARIA option/radio roles */
function extractAriaOptions() {
  const roleSelectors = '[role="option"], [role="radio"], [role="checkbox"], [role="menuitemradio"]';
  const els = Array.from(document.querySelectorAll(roleSelectors)).filter(isVisible);
  return els.map((el) => ({ element: el, text: cleanText(el), inputEl: null }))
            .filter(o => o.text.length > 1);
}

/** Extract elements with common quiz option class patterns */
const OPTION_CLASS_PATTERNS = [
  ".option", ".answer", ".choice", ".answer-choice", ".quiz-option",
  ".quiz-answer", ".response", ".answer-option", ".mc-option",
  "[class*='option']", "[class*='answer']", "[class*='choice']",
];

function extractClassOptions() {
  for (const sel of OPTION_CLASS_PATTERNS) {
    const els = Array.from(document.querySelectorAll(sel)).filter(isVisible);
    if (els.length >= 2 && els.length <= 12) {
      const mapped = els.map((el) => ({
        element: el,
        text: cleanText(el),
        inputEl: el.querySelector('input[type="radio"], input[type="checkbox"]'),
      })).filter(o => o.text.length > 1);
      if (mapped.length >= 2) return mapped;
    }
  }
  return [];
}

/** Extract regular buttons that look like answer choices */
function extractButtonOptions() {
  const buttons = Array.from(document.querySelectorAll("button")).filter(isVisible);
  // Exclude buttons with submit/next/skip-style text
  const skipWords = /submit|next|skip|continue|back|previous|prev|cancel|close|finish|done/i;
  const optionButtons = buttons.filter((btn) => {
    const text = cleanText(btn);
    return text.length > 1 && !skipWords.test(text);
  });
  if (optionButtons.length < 2) return [];
  return optionButtons.map((btn) => ({ element: btn, text: cleanText(btn), inputEl: null }));
}

// ─── ANSWER LOGIC ────────────────────────────────────────────

/**
 * Master answer selector.
 * Plug-in architecture: tries AI first (if enabled), falls back to heuristics.
 *
 * @param {string} questionText
 * @param {Array<{text: string}>} options
 * @returns {Promise<number>} index of the best option (0-based)
 */
async function selectBestAnswer(questionText, options) {
  // ── GPT / AI path ──────────────────────────────────────────
  if (CONFIG.GPT_ENABLED && CONFIG.GPT_API_KEY) {
    try {
      const idx = await askGPT(questionText, options);
      if (idx !== null) return idx;
    } catch (e) {
      warn("GPT failed, falling back to heuristics:", e.message);
    }
  }

  // ── Rule-based heuristics ──────────────────────────────────
  return heuristicAnswer(questionText, options);
}

/**
 * Heuristic answer selection using text-analysis rules.
 * Scores each option and returns the index of the highest scorer.
 */
function heuristicAnswer(questionText, options) {
  const q = questionText.toLowerCase();
  const scores = options.map((opt, idx) => {
    const t = opt.text.toLowerCase();
    let score = 0;

    // ── True/False detection ────────────────────────────────
    if (/true or false|is it true|is this true/i.test(q)) {
      if (t === "true")  score += 10;
    }

    // ── "All of the above" / "None of the above" ───────────
    if (/all of the (above|following)/i.test(t))  score += 5;
    if (/none of the (above|following)/i.test(t)) score -= 5;

    // ── Longest answer heuristic (often most complete) ─────
    score += t.length * 0.02;

    // ── Negative language reduces score ────────────────────
    if (/\bnot\b|\bnever\b|\bno\b|\bnone\b/i.test(t)) score -= 2;

    // ── Keyword matching between question and option ────────
    const qWords = new Set(q.split(/\W+/).filter((w) => w.length > 4));
    const tWords = t.split(/\W+/).filter((w) => w.length > 4);
    for (const word of tWords) {
      if (qWords.has(word)) score += 3;
    }

    // ── Middle-option bias (B/C) — slight boost ─────────────
    if (idx > 0 && idx < options.length - 1) score += 0.5;

    log(`  Option [${idx}] "${opt.text.slice(0,40)}" → score ${score.toFixed(2)}`);
    return score;
  });

  const bestIdx = scores.indexOf(Math.max(...scores));
  log(`Heuristic chose option [${bestIdx}]: "${options[bestIdx].text.slice(0,60)}"`);
  return bestIdx;
}

/**
 * Ask GPT for the answer.
 * Returns the 0-based index or null on failure.
 */
async function askGPT(questionText, options) {
  const numbered = options.map((o, i) => `${i + 1}. ${o.text}`).join("\n");
  const prompt = `You are a quiz assistant. Given the following multiple-choice question, reply ONLY with the number of the correct answer (1, 2, 3, ...). Do not explain.\n\nQuestion: ${questionText}\n\nOptions:\n${numbered}`;

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${CONFIG.GPT_API_KEY}`,
    },
    body: JSON.stringify({
      model: CONFIG.GPT_MODEL,
      max_tokens: CONFIG.GPT_MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) throw new Error(`GPT HTTP ${response.status}`);
  const data = await response.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  const num  = parseInt(text, 10);
  if (isNaN(num) || num < 1 || num > options.length) {
    warn("GPT returned unexpected value:", text);
    return null;
  }
  log(`GPT chose option [${num - 1}]: "${options[num - 1].text.slice(0, 60)}"`);
  return num - 1;
}

// ─── ACTION LAYER ─────────────────────────────────────────────

/**
 * Click an answer option.
 * If the option wraps a radio/checkbox, we also directly set its checked state.
 */
async function clickOption(option) {
  log("Clicking option:", option.text.slice(0, 60));

  if (option.inputEl) {
    option.inputEl.checked = true;
    option.inputEl.dispatchEvent(new Event("change", { bubbles: true }));
  }

  simulateClick(option.element);

  // Some frameworks need a second tick to register the selection
  await sleep(150);
  simulateClick(option.element);
}

/**
 * Find and click the "Submit Answer" button.
 * Returns true if found & clicked, false otherwise.
 */
async function clickSubmit() {
  const submitPatterns = /submit|check|confirm|verify|answer|done|validate/i;
  const skipPatterns   = /next|skip|back|prev|previous|cancel|close/i;

  const button = findButton(submitPatterns, skipPatterns);
  if (button) {
    log("Clicking Submit:", cleanText(button).slice(0, 40));
    simulateClick(button);
    return true;
  }

  warn("Submit button not found — page may auto-advance.");
  return false;
}

/**
 * Find and click the "Next" button.
 * Returns true if found & clicked, false otherwise.
 */
async function clickNext() {
  const nextPatterns = /next|continue|proceed|forward|›|»|→/i;

  const button = findButton(nextPatterns, null);
  if (button) {
    log("Clicking Next:", cleanText(button).slice(0, 40));
    simulateClick(button);
    return true;
  }

  log("No Next button found — quiz may be complete.");
  return false;
}

/**
 * Generic button finder.
 * Looks in: <button>, <input[type=button/submit]>, <a>, <div[role=button]>
 */
function findButton(includePattern, excludePattern) {
  const selectors = [
    'button',
    'input[type="button"]',
    'input[type="submit"]',
    'a[href]',
    '[role="button"]',
    '[class*="btn"]',
    '[class*="button"]',
  ];

  for (const sel of selectors) {
    const candidates = Array.from(document.querySelectorAll(sel)).filter(isVisible);
    for (const el of candidates) {
      const text = cleanText(el);
      if (!text) continue;
      if (!includePattern.test(text)) continue;
      if (excludePattern && excludePattern.test(text)) continue;
      return el;
    }
  }
  return null;
}

// ─── MAIN LOOP ────────────────────────────────────────────────

let isRunning  = false;
let stopSignal = false;

/**
 * Primary quiz-solving loop.
 * Called from popup.js via chrome.runtime messages.
 */
async function solveQuiz() {
  if (isRunning) { warn("Already running."); return; }
  isRunning  = true;
  stopSignal = false;

  log("━━━ Quiz Auto-Solver STARTED ━━━");
  notifyPopup({ type: "status", message: "🚀 Starting quiz solver…" });

  // Load config from storage (GPT key, delays, etc.)
  await loadConfig();

  let questionCount = 0;

  while (!stopSignal && questionCount < CONFIG.MAX_QUESTIONS) {
    questionCount++;
    log(`\n─── Question #${questionCount} ───`);
    notifyPopup({ type: "status", message: `🔍 Solving question #${questionCount}…` });

    // ── 1. Detect question ───────────────────────────────────
    const questionData = detectQuestion();
    if (!questionData) {
      warn("No question found. Stopping.");
      notifyPopup({ type: "status", message: "⚠️ No question detected. Stopped." });
      break;
    }
    log("Question:", questionData.text.slice(0, 100));

    // ── 2. Detect options ────────────────────────────────────
    await sleep(300);
    const options = detectOptions();
    if (options.length < 2) {
      warn("Fewer than 2 options found. Stopping.");
      notifyPopup({ type: "status", message: "⚠️ Could not find answer options. Stopped." });
      break;
    }

    // ── 3. Decide best answer ────────────────────────────────
    const bestIdx = await selectBestAnswer(questionData.text, options);
    const chosen  = options[bestIdx];

    // ── 4. Click the chosen option ───────────────────────────
    await sleep(CONFIG.DELAY_BEFORE_SELECT);
    await clickOption(chosen);
    notifyPopup({ type: "status", message: `✅ Selected: "${chosen.text.slice(0, 40)}"` });

    // ── 5. Click Submit ──────────────────────────────────────
    await sleep(CONFIG.DELAY_BEFORE_SUBMIT);
    const submitted = await clickSubmit();

    // ── 6. Wait for DOM to update post-submit ────────────────
    if (submitted) {
      await waitForDOMChange(CONFIG.MUTATION_TIMEOUT);
      await sleep(500);
    }

    // ── 7. Click Next ────────────────────────────────────────
    await sleep(CONFIG.DELAY_BEFORE_NEXT);
    const advanced = await clickNext();

    if (!advanced) {
      log("No Next button — quiz complete or blocked.");
      notifyPopup({ type: "done", message: `🎉 Quiz complete! Answered ${questionCount} question(s).` });
      break;
    }

    // ── 8. Wait for new question to load ─────────────────────
    const changeResult = await waitForDOMChange(CONFIG.MUTATION_TIMEOUT);
    await sleep(CONFIG.DELAY_AFTER_NEXT);
    log(`DOM change result: ${changeResult}`);
  }

  if (questionCount >= CONFIG.MAX_QUESTIONS) {
    notifyPopup({ type: "done", message: `⚠️ Stopped after ${CONFIG.MAX_QUESTIONS} questions (safety cap).` });
  }

  log("━━━ Quiz Auto-Solver FINISHED ━━━");
  isRunning = false;
}

/** Stop the loop on demand */
function stopQuiz() {
  stopSignal = true;
  log("Stop signal sent.");
  notifyPopup({ type: "status", message: "🛑 Stopping after current question…" });
}

// ─── CONFIG LOADER ────────────────────────────────────────────

async function loadConfig() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(["gpuEnabled", "gpuApiKey", "delaySelect", "delaySubmit", "delayNext"], (data) => {
      if (data.gpuEnabled  !== undefined) CONFIG.GPT_ENABLED          = data.gpuEnabled;
      if (data.gpuApiKey)                 CONFIG.GPT_API_KEY           = data.gpuApiKey;
      if (data.delaySelect)               CONFIG.DELAY_BEFORE_SELECT   = parseInt(data.delaySelect,  10);
      if (data.delaySubmit)               CONFIG.DELAY_BEFORE_SUBMIT   = parseInt(data.delaySubmit,  10);
      if (data.delayNext)                 CONFIG.DELAY_BEFORE_NEXT     = parseInt(data.delayNext,    10);
      log("Config loaded:", { GPT_ENABLED: CONFIG.GPT_ENABLED, DELAY_SELECT: CONFIG.DELAY_BEFORE_SELECT });
      resolve();
    });
  });
}

// ─── MESSAGING ───────────────────────────────────────────────

/** Send a message to the popup (if open) */
function notifyPopup(msg) {
  try {
    chrome.runtime.sendMessage(msg);
  } catch (_) { /* popup may be closed */ }
}

/** Listen for commands from popup.js */
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === "start") {
    solveQuiz();
    sendResponse({ ok: true });
  } else if (msg.action === "stop") {
    stopQuiz();
    sendResponse({ ok: true });
  } else if (msg.action === "ping") {
    sendResponse({ ok: true, running: isRunning });
  }
  return true; // keep channel open for async
});

log("Content script loaded. Send { action: 'start' } to begin.");
