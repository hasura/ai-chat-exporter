# Store listing

Texts for the "Store listing" tab of the Chrome Web Store developer dashboard.

## Name

```text
AI Chat Exporter
```

The name comes from the extension's manifest.

## Summary

At most 132 characters. This is the `description` line in `manifest.json`.

```text
Scan your claude.ai account, tick what you want, and download it as one zip. Read-only.
```

## Detailed description

The repository must be public before you submit, because this text and the privacy policy address point to it.

```text
Download your claude.ai account as one zip file. You choose what goes in it.

Click the extension's button on the site. It scans your account and shows what it found. Tick what you want, click Download, and pick where to save the file.

WHAT YOU CAN SAVE
• Conversations, each as a readable Markdown file and as the complete JSON, including edited branches
• Files: your uploads and the files the assistant created
• Artifacts, with every version
• Projects: instructions, knowledge files, project memory and the project's conversations
• Claude Code sessions run on the web
• Memory
• Skills you added
• Shared links, with a snapshot of each one
• Settings and profile

Personal and team workspaces are both covered. You can pick chats one by one, search by title, or take only recent ones.

HOW IT HANDLES YOUR DATA
• Read-only. It lists and downloads. It never sends a message, edits or deletes anything.
• It requests data only from claude.ai, in your own signed-in tab, and writes it to the file you choose on your computer.
• No sign-up, no analytics, no server of ours. Nothing is sent to the developer or to anyone else.
• The source code is public: https://github.com/hasura/ai-chat-exporter

GOOD TO KNOW
• Works in Chrome and other Chromium browsers, version 111 or newer.
• It relies on the same web interface the site itself uses. That interface is not documented, so a change on the site can break parts of the download until the extension is updated.
• The file count shown before you download is a minimum. The zip can contain more.
• A file the site no longer serves cannot be downloaded. Such files are listed on the final screen and in manifest.json inside the zip.
• Sessions that ran only on your own computer, the desktop app's local files and API Console data are not on the site and are not included.

This is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic.
```

## Other fields

| Field | Value |
| --- | --- |
| Language | English |
| Category | Choose in the dashboard. A productivity or tools category fits. |
| Homepage URL | https://github.com/hasura/ai-chat-exporter |
| Support URL | https://github.com/hasura/ai-chat-exporter/issues |
| Mature content | No |

## Images

| Asset | File |
| --- | --- |
| Store icon, 128x128 | `dist/icons/128.png` after `node build.mjs` |
| Screenshot 1, 1280x800 | `store/screenshots/01-scan-then-choose.png` |
| Screenshot 2, 1280x800 | `store/screenshots/02-pick-chats.png` |
| Screenshot 3, 1280x800 | `store/screenshots/03-exporting.png` |
| Screenshot 4, 1280x800 | `store/screenshots/04-finished.png` |
| Small promo tile, 440x280 (optional) | `store/screenshots/promo-tile-440x280.png` |

The screenshots show the real panel running on invented sample data.
