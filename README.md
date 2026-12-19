# AI Chat Exporter

A browser extension that downloads your claude.ai data as one zip. It scans your account first,
shows what it found, and exports only what you tick.

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/pfpciddljepfendbhepeopimnobgmdfh)**

It is read-only. It lists and downloads; it never sends a message, edits or deletes anything.
It requests data only from claude.ai, from your own signed-in tab, and writes it to a file on your
computer. Nothing is sent to the authors or to anyone else. See [PRIVACY.md](PRIVACY.md).

![The panel after a scan, with sample data](store/screenshots/01-scan-then-choose.png)

## Unofficial tool: read Anthropic's terms yourself

This is an independent project. It is not made, endorsed or sponsored by Anthropic.

The extension reads your account through the web interface that the claude.ai site itself uses,
from your signed-in tab. Anthropic's [Consumer Terms](https://www.anthropic.com/legal/consumer-terms)
(section 3) restrict accessing the service "through automated or non-human means" and restrict
harvesting data from it. Whether those restrictions apply to exporting your own account with a tool
like this has not been confirmed with Anthropic. Read the terms that apply to your account and
decide for yourself before you use it.

Anthropic also has its own export, under Settings > Privacy > Export data
([help article](https://privacy.claude.com/en/articles/9450526-how-can-i-export-my-claude-data)).

## Install (Chrome, Edge, Brave, Arc)

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/pfpciddljepfendbhepeopimnobgmdfh) and pin "AI Chat Exporter" from the
puzzle-piece menu so its button is visible. The store version updates itself.

### Install manually

1. Build it (see below) or unzip a release. You get a folder that contains `manifest.json`.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick that folder.
5. Pin "AI Chat Exporter" from the puzzle-piece menu so its button is visible.

To update, replace the folder's contents with the new version and click the reload arrow on the
extension's card in `chrome://extensions`.

## Use

1. Sign in to claude.ai.
2. Click the AI Chat Exporter button. On any other site it opens claude.ai first.
3. Wait for the scan. The list appears in a few seconds; file sizes keep filling in for about a
   minute on a large account, and you do not have to wait for them.
4. Tick what you want. Open a row with its arrow to pick individual chats, search by title, or
   narrow to recently updated chats. "My things" is the starting choice: everything of yours,
   with teammates' shared projects left unticked.
5. Click **Download** and choose where to save the zip. Keep the tab open until it finishes.

## What can be exported

For each workspace (personal and team) on the account:

- Chats, each with a readable `conversation.md` and the complete `conversation.json` (every branch)
- Files in chats: your uploads and the files Claude created
- Artifacts, with every version
- Projects: instructions, knowledge documents and files, project memory, and the project's chats
- Claude Code sessions (on the web): the session record, the full event log, and a transcript.
  This includes runs started by scheduled tasks and Cowork sessions, which claude.ai's own session
  list leaves out
- Projects with threads: the project's own chat and each thread, with `thread.md` (your messages
  and Claude's replies as you saw them), the full work log, the project's details, members, agent,
  and the chats moved into it. Your home chat with Claude is included too. Project memory is saved
  when claude.ai answers for it; otherwise `manifest.json` lists it under `not_available`
- Memory, including the individual memory files
- Skills: the list, and the `.skill` file of each skill you added (built-in ones on request)
- Shared links, with a snapshot of each shared chat
- Settings: profile, styles, connectors, preferences, Claude Code scheduled tasks, routines and
  a list of their runs, and cloud environments
- Library: your Artifacts and Claude Docs, the folders, and each item's record

Some data in claude.ai's own export (your home chat with Claude, project memory, the library,
sign-in history) comes from addresses this extension does not know yet. Under "Help find missing
data" in the panel, "Save request log" saves the addresses, statuses and headers of the requests
claude.ai's own pages made in that tab, with sign-in details left out and no chat content, so they
can be added.

The zip opens with `index.md`, which links to every exported chat, and `manifest.json`, which
records what was selected, the counts, and anything that could not be downloaded.

The zip holds private data: your chats and files, your name and email address, and your settings
as claude.ai returns them, including the definitions of connectors you added and the environment
variables of your Claude Code cloud environments. Store and share it
with that in mind.

## Limits

- Chromium browsers only (Chrome 111 or newer). Not Firefox or Safari.
- It uses the same web API the claude.ai site uses. That API is not documented or promised by
  Anthropic, so a change on their side can break parts of the export until the extension is updated.
- The file count and size shown before you download are a lower bound. Some files are only found
  when a chat is read in full, so the zip can hold more files and be larger than the scan said.
- A file that claude.ai no longer serves cannot be downloaded. It is listed under `failed`
  in `manifest.json` and on the final screen.
- A single file of 4 GB or more is not supported. The zip as a whole can be larger than 4 GB.
- Things that live outside claude.ai are not included: Claude Code sessions run only on your own
  computer, the desktop app's local files, and API Console data.

## How it stays on claude.ai

- The manifest asks for one permission (`scripting`) and one site (`https://claude.ai/*`).
- The background script makes no network requests. It only adds the panel to the claude.ai tab
  when you click the button.
- Every request the panel makes goes through one client (`src/api.js`), which refuses any address
  that is not on the site the panel runs on (`test/api.test.mjs`). If claude.ai answers a request
  with a redirect to another address, the browser follows it, as it does when you open the same
  file on the site.
- There is no analytics code and no remotely loaded code. The whole extension is the two bundled
  scripts in `dist/`.

## Build from source

    npm install
    node build.mjs        # writes the loadable extension to dist/
    npm test              # builds, then runs every test (the panel test needs Chrome; set CHROME to its path)

To check a real export against claude.ai's own export (Settings, Export data), put the app's
`*-000.zip` files in one folder and run

    python3 -I test/compare_with_app_export.py <folder with the app's zips> <extension zip>

It prints the comparison table, lists each item the extension's zip is missing, and exits with 1
if any row is short.

`src/` holds the code: `scan.js` (what the account holds), `selection.js` (what is ticked),
`export.js` (downloads into the zip), `zip.js` (streaming zip writer with ZIP64), `render.js`
(Markdown transcripts), `api.js` (read-only client with retry), `panel.js` and `panel.css` (the
panel), `content.js` and `background.js` (the extension shell). `packaging/README.md` is the short
install note that goes into the extension zip.

## Store listing material

The extension is published on the [Chrome Web Store](https://chromewebstore.google.com/detail/pfpciddljepfendbhepeopimnobgmdfh).
`store/` holds what its listing needs: `listing.md` (texts), `privacy-practices.md`
(answers for the dashboard's privacy tab), and `screenshots/`. The screenshots are made from a demo
page that runs the real panel on invented data:

    node build.mjs && node store/demo/shoot.mjs

## Licence

MIT. See [LICENSE](LICENSE).
