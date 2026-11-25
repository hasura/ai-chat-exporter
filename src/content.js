// Injected into the claude.ai tab when the toolbar button is clicked. The first click builds the
// panel; later clicks show or hide it.
import { createPanel } from './panel.js';

const KEY = '__aiChatExporterPanel';
if (globalThis[KEY]) {
  globalThis[KEY].toggle();
} else {
  let version = 'dev';
  try { version = chrome.runtime.getManifest().version; } catch { /* not running as an extension */ }
  globalThis[KEY] = createPanel({ version });
}
