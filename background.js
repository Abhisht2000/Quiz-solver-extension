/**
 * background.js — Service Worker (Manifest V3)
 * Handles extension lifecycle and message routing between popup and content scripts.
 */

chrome.runtime.onInstalled.addListener(() => {
  console.log("[QuizSolver] Extension installed.");
});

// Forward messages from popup → active tab content script
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only relay messages that come from the popup (no tabId on sender)
  if (sender.tab) return; // came from content script, ignore

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs.length) { sendResponse({ ok: false, error: "No active tab" }); return; }
    chrome.tabs.sendMessage(tabs[0].id, msg, (resp) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse(resp);
      }
    });
  });

  return true; // async response
});
