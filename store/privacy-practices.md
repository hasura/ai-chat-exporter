# Privacy practices

Answers for the "Privacy practices" tab of the Chrome Web Store developer dashboard, and notes for
the reviewer.

## Single purpose

```text
Lets a signed-in user download their own claude.ai account data (the chats, files, artifacts, projects and related items they select) as one zip file saved on their computer.
```

## Justification for the scripting permission

```text
When the user clicks the toolbar button, the extension calls chrome.scripting.executeScript to add its panel (content.js, packaged in the extension) to the claude.ai tab. Nothing is injected before that click, and nothing is injected on any other site.
```

## Justification for host access to https://claude.ai/*

```text
claude.ai is the only site the extension works on. The host permission is needed to add the panel to the claude.ai tab when the user clicks the button. The panel then reads the user's own data from claude.ai with the user's existing session and writes it to a zip file on the user's computer. No other host is requested.
```

## Remote code

Answer: **No, I am not using remote code.**

All code is in the package (`background.js` and `content.js`). There is no `eval`, no
`new Function`, no `importScripts` and no script loaded from a network address.

## Data usage

The Web Store counts data as handled even when it is only processed on the user's computer, so the
form should be answered for what the extension reads, although none of it leaves the computer.

What the extension reads from claude.ai and writes into the user's zip:

| Kind of data | Read by the extension |
| --- | --- |
| Name and email address of the account | Yes, saved in `account/account.json` |
| Conversations with the assistant | Yes |
| Content of the site: files, artifacts, projects, memory, skills, settings | Yes |
| Passwords, cookies, session tokens | No. The browser attaches the session; the extension does not read it |
| Location, browsing history, activity on other sites | No |
| Health or payment information | Not as a category. Chats and files contain whatever the user put in them |

The three statements the form asks the developer to certify are true for this code:

- The data is not sold or transferred to third parties.
- The data is not used or transferred for purposes unrelated to the single purpose.
- The data is not used or transferred to determine creditworthiness or for lending.

Privacy policy address (works once the repository is public): https://github.com/hasura/ai-chat-exporter/blob/main/PRIVACY.md

## Notes for the reviewer

For the "Test instructions" tab.

```text
The extension needs a signed-in claude.ai account. It only reads from the account; it does not send messages or change anything.

1. Sign in at https://claude.ai.
2. Click the extension's toolbar button. A panel opens on the right and scans the account.
3. When the list appears, leave the ticks as they are or change them, then click Download.
4. Choose where to save the zip. The panel shows progress and then a summary.
5. Open the zip: index.md links to every exported chat.

Clicking the button on any other site opens claude.ai first.
```
