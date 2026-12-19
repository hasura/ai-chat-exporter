// Toolbar button: open the export panel on the claude.ai tab. If the current tab is not claude.ai,
// open claude.ai in a new tab and show the panel there.
import { NAME } from './brand.js';
import { installRecorder } from './recorder.js';

const CLAUDE = /^https:\/\/claude\.ai\//;

async function showPanel(tabId) {
  // The request log (see recorder.js) starts with the panel; it only lives in this tab's memory.
  try { await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: installRecorder }); } catch (e) { console.warn(`${NAME} could not start its request log:`, e); }
  return chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id != null && CLAUDE.test(tab.url || '')) {
    try { await showPanel(tab.id); } catch (e) { console.warn(`${NAME} could not open its panel:`, e); }
    return;
  }
  const created = await chrome.tabs.create({ url: 'https://claude.ai/new' });
  const onUpdated = (tabId, info) => {
    if (tabId !== created.id || info.status !== 'complete') return;
    chrome.tabs.onUpdated.removeListener(onUpdated);
    showPanel(tabId).catch((e) => console.warn(`${NAME} could not open its panel:`, e));
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  setTimeout(() => chrome.tabs.onUpdated.removeListener(onUpdated), 60000);
});
