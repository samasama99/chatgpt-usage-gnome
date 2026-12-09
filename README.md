# AI Usage — GNOME Shell

An internal GNOME Shell extension that shows **ChatGPT/Codex**, **Claude**, and **Gemini** subscription usage in the top bar, with a neutral GNOME-style look.

> This is an internal team tool and is not an official OpenAI, Anthropic, or Google product.

```text
[gauge]  5h 82% · W 97%                                                                # one subscription
[gauge]  Claude 5h 64% · W 91%   GPT 5h 82% · W 97%   Gemini 5h 87% · W 96%            # all three
```

Click the indicator to see how much quota you have left for each subscription (Claude, ChatGPT, and Gemini), with progress bars, reset countdowns, ChatGPT reset credits and billing date, Claude extra usage when enabled, update state, and manual refresh.

## What it does

- Uses your existing Codex, Claude Code, and Antigravity (`agy`) logins; no second authentication flow.
- ChatGPT: reads `$CODEX_HOME/auth.json`, `~/.codex/auth.json`, or `~/.config/codex/auth.json` and talks to `chatgpt.com`.
- Claude: reads `$CLAUDE_CONFIG_DIR/.credentials.json` or `~/.claude/.credentials.json` and talks to `api.anthropic.com`. The token is only read and never refreshed. If it expires, open Claude Code once to refresh it.
- Gemini: runs `agy usage --json` (using your existing Antigravity sign-in) and reads the `Gemini Models` 5-hour and weekly quota limits.
- Stores no tokens, usage history, analytics, or telemetry.
- Runs no daemon or helper server, and reads no local session logs.
- Supports GNOME Shell 46–51.

## Preferences

Open **Settings** from the extension popup, or run:

```bash
gnome-extensions prefs chatgpt-usage@samasama99
```

Available options:

- **Subscriptions** — turn **Automatic** on to show every signed-in service, or turn it off to toggle **Claude**, **ChatGPT**, and **Gemini** individually in any combination.
- **Show panel icon** — hide the panel icon and keep only the usage text.
- **Panel position** — `Left` places it before the workspace controls, `Right` places it after them, and `Center` moves it to the middle of the panel.
- **Panel background** — enable a rounded colored background behind the indicator and choose a `#RRGGBB` color.

Settings apply live; the extension does not need to be restarted.

## Polling

Each subscription is polled independently with a provider-appropriate cadence:

- **ChatGPT**: 60s idle, temporarily speeding up (`8s → 13s → 21s → 34s → 55s → 60s`) when fresh consumption is detected.
- **Claude**: 300s (5m) idle (`120s → 180s → 240s → 300s` on activity) to stay well within Anthropic's OAuth usage rate limits.
- **Gemini**: 180s (3m) idle (`60s → 120s → 180s` on activity).

The extension also refreshes on startup, after resume, at a known reset boundary, and when the popup is opened with stale data (unless currently in a failure/rate-limit backoff window). General failures back off to `60s → 120s → 240s → 300s`. HTTP 429 rate-limit errors back off to `120s → 240s → 480s → 900s` (honoring any larger `Retry-After` header and ignoring `Retry-After: 0`).

## Reset credits and billing date (ChatGPT only)

The normal usage response is used for the available reset-credit count when it exposes one. If it does not, the extension makes a best-effort read of the same internal reset-credit endpoint used by Codex surfaces. This is read-only; the extension does not redeem or consume resets.

The extension also makes a best-effort read of ChatGPT subscription metadata to show **Next billing** when the backend provides an active-until date and explicitly says the subscription will renew. If renewal is disabled it shows **Plan active until** instead. If reliable subscription metadata is unavailable, no billing date is shown.

Subscription metadata is cached for six hours so the normal 8–60 second quota polling never turns into repeated billing requests.

## Extra usage (Claude)

Claude has no reset credits, and its usage endpoint exposes no billing date. When **extra usage** (paid usage beyond the plan) is turned on for your account, the Claude section shows the amount spent this period and the monthly limit, e.g. `Extra usage · $271.40 / $500.00 · resets Dec 1`. This comes from the same usage response, so it costs no extra request. Nothing is shown when extra usage is off.

## Install

```bash
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/samasama99/chatgpt-usage-gnome/main/install.sh | bash
```

The installer replaces the temporary `Quota Monitor` build automatically and installs:

```text
~/.local/share/gnome-shell/extensions/chatgpt-usage@samasama99/
```

No root access is required.

## Development

```bash
npm install --ignore-scripts
npm run check
npm run pack:extension
```

TypeScript is development-only. The runtime is plain readable GJS JavaScript plus the stylesheet, metadata, license, and icon asset.

## Security

Authenticated requests are restricted to fixed `chatgpt.com` endpoints (usage, reset-credit metadata, subscription metadata) and one fixed `api.anthropic.com` endpoint (Claude usage). They are read-only, and each token is sent only to its own service. Authenticated HTTP redirects are refused, and tokens are never logged or persisted by the extension.

See [SECURITY.md](SECURITY.md) for the threat model.

## License

GPL-2.0-or-later
