# AI Chat Exporter

Downloads your claude.ai data as one zip. It scans your account first, shows what it found, and
exports only what you tick. It is read-only: it never sends a message, edits or deletes anything.

## Install (Chrome, Edge, Brave, Arc)

1. Unzip the download. You get a folder that contains `manifest.json`.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder.
5. Pin "AI Chat Exporter" from the puzzle-piece menu so its button is visible.

To update, replace the folder's contents with the new version and click the reload arrow on the
extension's card in `chrome://extensions`.

## Use

1. Sign in to claude.ai.
2. Click the AI Chat Exporter button. On any other site it opens claude.ai first.
3. Wait for the scan. The list appears in a few seconds; file sizes keep filling in for about a
   minute on a large account, and you do not have to wait for them.
4. Tick what you want. Open a row with its arrow to pick individual chats.
5. Click **Download** and choose where to save the zip. Keep the tab open until it finishes.
