/**
 * popup.js — Popup controller
 * Handles UI, settings persistence, and messaging to content.js
 */

const statusBar  = document.getElementById("statusBar");
const btnStart   = document.getElementById("btnStart");
const btnStop    = document.getElementById("btnStop");
const gptToggle  = document.getElementById("gptToggle");
const apiKeyField= document.getElementById("apiKeyField");
const apiKey     = document.getElementById("apiKey");
const delaySelect= document.getElementById("delaySelect");
const delaySubmit= document.getElementById("delaySubmit");
const delayNext  = document.getElementById("delayNext");
const saveBtn    = document.getElementById("saveBtn");

// ── Status display ────────────────────────────────────────────
function setStatus(text, type = "") {
  statusBar.className = "status-bar " + type;
  const pulse = type === "active"
    ? `<span class="pulse"></span>`
    : "";
  statusBar.innerHTML = pulse + `<span>${text}</span>`;
}

// ── Load saved settings ───────────────────────────────────────
chrome.storage.sync.get(["gpuEnabled", "gpuApiKey", "delaySelect", "delaySubmit", "delayNext"], (data) => {
  gptToggle.checked    = !!data.gpuEnabled;
  apiKey.value         = data.gpuApiKey    || "";
  delaySelect.value    = data.delaySelect  || 600;
  delaySubmit.value    = data.delaySubmit  || 1000;
  delayNext.value      = data.delayNext    || 1500;
  apiKeyField.style.display = gptToggle.checked ? "block" : "none";
});

// ── GPT toggle ────────────────────────────────────────────────
gptToggle.addEventListener("change", () => {
  apiKeyField.style.display = gptToggle.checked ? "block" : "none";
});

// ── Save settings ─────────────────────────────────────────────
saveBtn.addEventListener("click", () => {
  chrome.storage.sync.set({
    gpuEnabled:   gptToggle.checked,
    gpuApiKey:    apiKey.value.trim(),
    delaySelect:  parseInt(delaySelect.value, 10),
    delaySubmit:  parseInt(delaySubmit.value, 10),
    delayNext:    parseInt(delayNext.value,   10),
  }, () => {
    saveBtn.textContent = "✓ Saved!";
    setTimeout(() => { saveBtn.textContent = "💾 Save Settings"; }, 1500);
  });
});

// ── Start ─────────────────────────────────────────────────────
btnStart.addEventListener("click", () => {
  btnStart.disabled = true;
  btnStop.disabled  = false;
  setStatus("🚀 Starting…", "active");

  chrome.runtime.sendMessage({ action: "start" }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok) {
      setStatus("❌ Could not connect to page. Refresh and retry.", "error");
      btnStart.disabled = false;
      btnStop.disabled  = true;
    }
  });
});

// ── Stop ──────────────────────────────────────────────────────
btnStop.addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "stop" });
  btnStop.disabled  = true;
  btnStart.disabled = false;
  setStatus("🛑 Stopping…");
});

// ── Listen for status updates from content.js ─────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "status") {
    setStatus(msg.message, "active");
  } else if (msg.type === "done") {
    setStatus(msg.message, "done");
    btnStart.disabled = false;
    btnStop.disabled  = true;
  } else if (msg.type === "error") {
    setStatus(msg.message, "error");
    btnStart.disabled = false;
    btnStop.disabled  = true;
  }
});

// ── Ping to check if already running ──────────────────────────
chrome.runtime.sendMessage({ action: "ping" }, (resp) => {
  if (resp?.running) {
    btnStart.disabled = true;
    btnStop.disabled  = false;
    setStatus("⚡ Solver running…", "active");
  }
});
