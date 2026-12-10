# mailman — Features, Flows & How It Works

*A complete tour of everything mailman does today — written so a
non-technical reader and an engineer can both follow it. Non-technical
readers can stop at the end of each **“In plain words”** note; the
**“Under the hood”** lines are for the technically curious.*

---

## 1. What is mailman? (the one-paragraph version)

**mailman lets you send and read email just by asking your AI assistant in
plain English** — “send those docs to Kalpesh,” “show my last 10 emails,”
“reply politely and decline.” It plugs into AI coding tools (Claude Code,
Cursor, Gemini CLI, Windsurf, Codex) and talks to your Gmail directly. You
set it up once, and it works from anywhere you use your AI tool.

> **Under the hood:** mailman is a Node.js **MCP server** (Model Context
> Protocol). Your AI tool launches it over a pipe (`npx -y @integratex/mailman`)
> and calls its “tools” from natural language. It reaches Gmail two ways:
> **SMTP/IMAP** (for App Password accounts) or the **Gmail REST API** (for
> OAuth2 accounts). Pure Node — same behavior on macOS, Linux, Windows.

---

## 2. The two ways you interact with mailman

mailman has **two front doors**. This split is intentional and is the single
most important idea for understanding it.

| | **The AI door (MCP tools)** | **The terminal door (CLI)** |
|---|---|---|
| Who uses it | Your AI assistant, on your behalf | You, typing commands |
| For what | Everyday email: send, read, search, schedule | Setup, accounts, diagnostics, credentials |
| Example | *“mailman, email this to Kalpesh”* | `mailman init`, `mailman doctor` |
| Why separate | An AI should never touch credentials or system-level settings | Anything sensitive or destructive stays out of the AI’s reach |

> **In plain words:** Talking to your AI = sending/reading mail. Typing
> `mailman ...` yourself = installing, adding accounts, and fixing problems.

---

## 3. Core safety idea: nothing sends without your OK

Every send follows a **draft → preview → confirm** flow. mailman *never*
sends an email the moment you ask. It first prepares a draft and shows you
exactly what will go out; only after you say “yes” does it actually send.

```mermaid
flowchart LR
    A["You: 'send X to Kalpesh'"] --> B["Claude composes<br/>subject + body"]
    B --> C["draft_email<br/>(prepares, does NOT send)"]
    C --> D["Preview shown to you:<br/>From / To / Subject / Attachments"]
    D -->|"you say 'yes'"| E["confirm_send<br/>(the ONLY tool that sends)"]
    D -->|"you say 'change it'"| B
    E --> F["✅ Sent + desktop notification"]
```

> **In plain words:** You always see a preview and confirm before anything
> leaves your machine.
>
> **Under the hood:** `draft_email` creates a short-lived draft (default
> 10-minute TTL) and returns a preview. `confirm_send` is the *only* tool
> that dispatches mail, and it’s **idempotent** — retrying after an
> ambiguous result returns the original send instead of double-sending.

---

## 4. Feature list (grouped)

### 4.1 Setup & accounts
- **One-command setup wizard** — `mailman init` adds your first Gmail
  account, encrypts the credentials, sets it as default, and writes the MCP
  config into whichever AI tools you pick.
- **Multiple accounts** — add as many as you like; one is the default.
- **Two login methods** — simple **App Password** (default) or **OAuth2**
  (for Workspace admins who disabled app passwords, or Google Contacts).
- **Editor registration** — `mailman register` wires mailman into Claude
  Code, Cursor, Gemini CLI, Windsurf, or Codex (idempotent — safe to re-run).

> **Under the hood:** Accounts live in `accounts.json` (encrypted). App
> Password needs only your email + a 16-char Google app password; OAuth2 uses
> *your own* Google Cloud client and a loopback browser consent flow (with an
> `ssh -L` fallback for headless boxes).

### 4.2 Sending email
- **Natural-language send** with the draft/preview/confirm safety flow above.
- **To / Cc / Bcc**, plain-text or HTML body.
- **“From Name”** — recipients see *“Kalpesh Gamit <you@gmail.com>”* instead
  of a bare address.
- **Auto signature** — a signature you set once is appended to every send.
- **Branded Message-ID** — each sent email carries an identifiable
  `mcp-mailman` Message-ID and `X-Mailer` header.

### 4.3 Attachments
- Attach **files, whole folders, or wildcard patterns** (`*.pdf`).
- **Preview what would attach** before drafting (`preview_attachments`).
- **Size guard** — refuses to exceed Gmail’s ~25 MB limit with a clear error.

### 4.4 Scheduled sends (“send this tomorrow at 9am”)
- Schedule an email for the future; it goes out **even if your AI tool is
  closed**.
- List and cancel pending scheduled sends.

```mermaid
flowchart LR
    A["'send tomorrow 9am'"] --> B["schedule_send<br/>saves to scheduled.json"]
    B --> C["Installs an OS timer<br/>(launchd / cron / Task Scheduler)"]
    C -. "9am arrives" .-> D["Ticker fires send-scheduled"]
    D --> E["✅ Sent + notification"]
```

> **Under the hood:** The first schedule installs a recurring OS job
> (launchd on macOS, cron on Linux, Task Scheduler on Windows). It calls
> `mailman send-scheduled --due`, which dispatches anything due through the
> same path as `confirm_send`, with retry-until-cap on failure.

### 4.5 Reading & searching your inbox
- **List recent emails** — “show my last 10” (inbox or sent).
- **Read a full email** — body + metadata (attachment info, not the bytes).
- **Search** — by keyword, sender, subject, date, `has:attachment`, etc.
- **Mailbox overview** — sent + inbox + unread counts + attachments in one call.

> **Under the hood:** Reads go through the **Gmail API** for OAuth2 accounts
> and **IMAP** for App Password accounts, normalized to one output shape.
> OAuth2 gets Gmail’s full search syntax; App Password gets a simpler subset
> (an honest capability difference, not a bug). Bodies cap at ~20k chars with
> a `truncated` flag.

### 4.6 Contacts & recipient suggestions
- **Auto-remembered recipients** — everyone you send to is remembered.
- **Fuzzy suggestions** — “email John” → mailman suggests matching addresses.
- **Manual address book** — add/remove contacts yourself.
- **Google Contacts merge** — for OAuth2 accounts.

### 4.7 Desktop notifications
- A native **“email sent”** desktop notification after each successful send —
  interactive *and* scheduled.
- **On by default**; disable with
  `mailman settings set desktopNotifications false`.

> **Under the hood:** Uses each OS’s built-in mechanism, no extra
> dependencies — macOS Notification Center (`osascript`), Linux `notify-send`,
> Windows toast. Best-effort: never blocks or fails a send. *(macOS note: it
> appears under “Script Editor’s” identity — ensure that’s allowed in System
> Settings → Notifications.)*

### 4.8 Security & privacy
- **Machine-bound encryption** — your credentials are encrypted with a key
  stored in your OS’s native keychain, never in a plain file.
- **Copy-proof** — copying the config to another machine yields useless
  ciphertext; mailman refuses to decrypt rather than degrade.
- **Audit log** — every action is logged locally (tool name + metadata, never
  bodies or credentials).

> **Under the hood:** AES-256-GCM over `accounts.json`/`scheduled.json`; the
> master key lives in Keychain / Credential Manager / Secret Service via
> `keytar`. `auth rotate-key` re-encrypts everything under a fresh key.

### 4.9 Keeping current
- **Update notice** — any command shows a one-line “update available” banner
  when a newer version is published (cached daily, never slows you down).
- **Self-update** — `mailman update` upgrades the global install in place.

### 4.10 Session reports
- **Turn past AI sessions into an email** — search this machine's own
  transcripts by project, branch or date, digest one or several, and send the
  summary. Useful for end-of-day reports and handovers.
- **`list_sessions`** returns metadata only (id, title, project, dates) —
  never transcript content. Call it with `projectsOnly: true` first for a
  per-project roll-up.
- **`read_session_digest`** returns a compact, scrubbed skeleton of up to 10
  sessions.
- **`mailman session list` / `session report`** do the same from the terminal,
  with a two-step picker (project, then sessions).

> **Under the hood:** the skeleton drops **every tool result** — both the bulk
> of a transcript's bytes and where pasted secrets land — keeping only prompts,
> one truncated line per reply, and each tool call's name + target. On a real
> 986 KB session that is a 51× cut to 19 KB. What survives is then scrubbed for
> known token shapes (API keys, GitHub/npm/Slack tokens, JWTs, `KEY=value`
> pairs, private-key blocks) and home paths shortened to `~`.
>
> **Neither tool summarizes.** They extract; the calling Claude session
> composes and sends through `draft_email` → preview → `confirm_send`. The CLI
> has no model, so `session report` prints a *mechanical* digest — files
> touched, commits, counts — and says so rather than pretending otherwise.

### 4.11 Diagnostics & maintenance
- `mailman doctor` — pre-flight checks in two parts: a **dependencies**
  section (Node, npm, and on Linux `libsecret`) and the environment checks
  (keychain reachable, Gmail SMTP/IMAP reachable with a verified TLS
  handshake, scheduler installed, plus a live login for every configured
  account). `--offline` skips the network checks.
- **`mailman doctor --fix`** — prints the exact install command for anything
  missing, per platform. It distinguishes two Linux failures that look
  identical from the outside: `libsecret` absent
  (`sudo apt install libsecret-1-0`) versus present-but-no-running-Secret-
  Service-daemon (`sudo apt install gnome-keyring`). Commands are **printed,
  never executed** — installing a system library needs root, and a CLI that
  silently `sudo`s to fix its own prerequisite is acting on a machine it does
  not own.
- `mailman status` — what’s configured right now, as a clean tree.
- `mailman reset` — wipe everything for a clean re-setup (requires `--yes`).

---

## 5. Two end-to-end walkthroughs

### First-time setup

```mermaid
flowchart TD
    A["npx @integratex/mailman init"] --> B["Enter email + App Password"]
    B --> C["Optional: From Name + signature"]
    C --> D["Credentials encrypted → OS keychain"]
    D --> E["Pick AI tools to register"]
    E --> F["MCP config written for each"]
    F --> G["Restart tool → say 'mailman, list my last 10 emails'"]
```

### A day-to-day send

1. You: *“mailman, send the checklist to Kalpesh.”*
2. Claude resolves the file, composes a subject/body, calls `draft_email`.
3. mailman shows the preview (From, To, Subject, attachment, signature note).
4. You: *“send it.”*
5. `confirm_send` dispatches → ✅ + a desktop notification.

---

## 6. Behind the scenes (architecture, for engineers)

```mermaid
flowchart TD
    subgraph Tool["Your AI tool"]
        Claude["Claude session"]
    end
    subgraph MM["mailman (stdio MCP server)"]
        Tools["MCP tools:<br/>draft/confirm/read/search/schedule/..."]
        Provider{"Account method?"}
        Store["Encrypted config<br/>accounts / contacts / settings / scheduled"]
        Key["OS keychain (keytar)"]
    end
    Gmail1["Gmail SMTP/IMAP"]
    Gmail2["Gmail REST API"]

    Claude -->|"JSON-RPC over stdio"| Tools
    Tools --> Provider
    Provider -->|"app-password"| Gmail1
    Provider -->|"oauth2"| Gmail2
    Tools --> Store
    Store -->|"decrypt with master key"| Key
```

- **Transport:** stdio JSON-RPC; the AI tool spawns mailman per session.
- **Output:** every tool returns plain JSON (host-agnostic) — rendering is
  the AI’s job, so any MCP host displays it its own way.
- **Errors:** structured `{ code, message }` so the AI can branch (retry on
  `RATE_LIMITED`, re-ask on `AMBIGUOUS_ACCOUNT`, etc.).
- **Storage (global, per-OS-user — never inside a project):**

  | OS | Path |
  |---|---|
  | macOS | `~/Library/Application Support/mcp-mailman/` |
  | Linux | `~/.config/mcp-mailman/` |
  | Windows | `%APPDATA%\mcp-mailman\` |

---

## 7. Full reference

### MCP tools (what Claude calls)

| Tool | Purpose |
|---|---|
| `draft_email` | Compose a send (sends at once with `autoSend`); supports `template`, `theme`, `fwd`/`reply` quoting, recipients by name, and the house style |
| `list_templates` | Browse the machine's templates (subject prefix + composition hint) and the house style rules; `category`/`search`/`all` |
| `save_template` / `remove_template` | Add, replace, delete or hide a template for the whole machine |
| `confirm_send` | Send the drafted email (only tool that sends) |
| `cancel_draft` | Discard a pending draft |
| `draft_campaign` | Prepare a personalised merge — N messages, one per recipient, with `{{name}}` placeholders (does not send) |
| `confirm_campaign` | Send a campaign; one approval covers all N. Resumes a partial run, never re-sends |
| `campaign_status` | Per-recipient state — sent / failed / pending; call with no id to list campaigns |
| `cancel_campaign` | Stop a campaign; pending become `skipped`, already-sent are reported |
| `schedule_send` | Send a draft at a future time |
| `list_scheduled` / `cancel_scheduled` | List / cancel scheduled sends |
| `list_recent_emails` | Recent inbox or sent mail |
| `read_email` | Full content of one email |
| `search_emails` | Search a folder / all mail |
| `get_mailbox_overview` | Sent + inbox + counts in one call |
| `suggest_recipients` | Ranked address suggestions for a name |
| `list_contacts` / `add_contact` / `remove_contact` | Address book (machine-wide) |
| `update_contact` | Save how a person is written to: `addressAs` ("Sir"), `greeting`, `tone`, `language`, `notes` |
| `preview_attachments` | What files a path/glob/dir would attach |
| `list_accounts` / `configure_account` / `update_account_profile` / `remove_account` | Account management |
| `get_settings` / `update_settings` | Machine-wide settings (incl. `autoBccSelf`, `autoSend`, `houseStyle`, `defaultSignature`) |
| `get_status` | Configured state (versions running, accounts, security, activity) |

### One machine, one house style

Everything mailman keeps lives in one config folder per machine
(`~/Library/Application Support/mcp-mailman` on macOS): contacts, send history,
settings, templates, signatures. Every Claude account and project on the
machine runs mailman against that folder, so they share all of it.

- **House style** (`settings.houseStyle`). mailman removes any greeting or
  sign-off the AI wrote and adds the house ones: the greeting from the To
  recipients' saved preferences ("Hi Ramesh Sir,", "Dear Anil,", "Hi Priya and
  Ankit,", "Hi all,"), the sign-off ("Regards,") before the signature unless
  the signature already opens with one. `lockTheme` keeps every HTML email on
  `emailTheme`; `headerPalette` fixes the polished header colour. `structure`
  and `tone` are guidance sent to every AI in the server instructions and
  `list_templates`.
- **Contact preferences** (`update_contact`): `addressAs`, `greeting`, `tone`,
  `language`, `notes`. Said once, used everywhere.
- **Recipients by name**: `draft_email` resolves "Ramesh" from contacts, or
  asks (`AMBIGUOUS_RECIPIENT`, `RECIPIENT_NOT_FOUND`). Never guesses.
- **Templates** (`templates.json`): your own beside the built-ins.
- **Default signature**: for accounts without their own.
- **Versions**: `mailman status` / `get_status` warn when an open session
  still runs an older mailman.

### Signatures

The per-account signature (or the machine's `defaultSignature` when the account
has none) is appended at draft time, so the preview you approve is what goes out.

- **Plain text or HTML, decided by content — or declared.** Paste the signature
  your mail client gave you and its `<br>`/`<i>`/`<a href>` render as written; a
  plain-text one has its newlines turned into `<br>` and its `&`/`<`/`>` escaped,
  so `<name@example.com>` cannot vanish into an unknown tag. The detected type is
  recorded on the account as `signatureType` at save time; pin it explicitly with
  `--signature-type text|html` (CLI) or `signatureType` (MCP) when detection
  cannot know what you meant.
- **Text sends get a readable signature too.** An HTML signature on a
  `bodyType: "text"` email is converted to a plain-text fallback (tags stripped,
  links kept as URLs) instead of being pasted in as raw markup, and the draft
  preview warns so you can upgrade the send to HTML.
- **Verify before it rides on real mail.** `update_account_profile` returns a
  `signaturePreview` (`renderedHtml` + `renderedText`) — the exact output
  compose will emit — and rejects the literal string `"null"` (a serialisation
  accident) instead of storing it.
- **Layout is allowed** — `table`, `td`, `div` — for a photo beside text or a
  two-column contact block. Only inline formatting and layout survive: `<script>`,
  event handlers, `javascript:` URLs and unbalanced tags are stripped, so a
  signature can never break the surrounding email.
- **A photo travels inside the message.** `mailman account profile
  --signature-image <path>` copies it into the config dir; reference it from the
  signature as `<img src="cid:mailman-signature">` and it is attached inline on
  every send that uses it. Inline rather than linked, because Gmail and Outlook
  block remote images by default. Capped at 200 KB — it rides on every message.
  *Gmail lists inline images in its attachment strip regardless of how the
  message is built; that is client behaviour, not something a sender controls.*

### Every HTML email carries a plain-text alternative

HTML sends go out as `multipart/alternative`. The HTML is untouched and a
generated text part rides alongside, so reply quoting, notification previews and
screen readers get something readable instead of an auto-conversion — and the
message does not read as HTML-only to a spam filter.

### CLI commands (what you type)

| Command | Purpose |
|---|---|
| `mailman init` | First-run setup wizard |
| `mailman account add/list/remove/set-default/profile` | Manage accounts, From Name, signature & signature photo |
| `mailman auth login` / `auth rotate-key` | OAuth2 consent / rotate encryption key |
| `mailman contacts list/add/remove` | Address book |
| `mailman settings get/set` | View / change settings (incl. `desktopNotifications`, `autoBccSelf`, `autoSend`) |
| `mailman register` | Register with AI editors |
| `mailman doctor` | Environment pre-flight checks |
| `mailman scheduled list` | Pending/sent/failed scheduled sends |
| `mailman status` | Configured state as a tree |
| `mailman update` (`upgrade`) | Self-update to the latest version |
| `mailman reset` | Wipe config for a clean re-setup (`--yes`) |
| `mailman help` / `examples` / `--version` | Help, examples, version |

---

## 8. Status — what’s built and verified

**Complete & closed (2026-07-02).**

- **All 10 build phases (0–9) implemented**, plus post-launch additions
  (`get_mailbox_overview`, From Name/signature, Message-ID branding, desktop
  notifications, passive update notice).
- **Verified against a live Gmail account** (App Password): send, list, read,
  and search all confirmed end-to-end on **macOS** and **Linux** (Docker).
- **Descoped by decision** (not open gaps): OAuth2 real-delivery verification
  (App Password is the supported path; OAuth2 stays smoke-tested) and Windows
  hardware verification (accepted as-is). A public npm release has since
  shipped as [`@integratex/mailman`](https://www.npmjs.com/package/@integratex/mailman).

*See also: [README.md](../README.md) · [PLAN.md](PLAN.md) (architecture) ·
[SKILLS.md](SKILLS.md) (tool specs) · [CLI.md](CLI.md) (commands) ·
[CROSS-OS.md](CROSS-OS.md) (per-OS support).*
