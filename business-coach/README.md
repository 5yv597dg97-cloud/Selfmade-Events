# Business coach

A private Telegram bot (or terminal chat) that coaches you on growing a business using Alex Hormozi's published frameworks: the value equation, Grand Slam Offers, the Core Four for leads, money models, CLOSER selling, retention and scaling. It's built on those books and talks, and it doesn't pretend to be him.

What it does:

- **Finds your bottleneck first.** Leads, conversion, price, retention or cash. Then it works on that.
- **Does the maths.** Price, margin, cost to win a customer, lifetime profit, close rate.
- **Gives you things to use straight away.** Offers with prices, outreach scripts, guarantees and targets, ending with a "Do this now" list.
- **Remembers your business.** Send `/business` with a description once and it uses it in every answer. It also remembers the conversation until you send `/new`.
- **Looks things up.** It searches the web when you ask about competitors, prices or the market.

It runs on Claude Opus 5.5 at high effort. If Claude declines a message, the request is automatically re-run on a fallback model.

## Commands

| Command | What it does |
|---|---|
| `/business <description>` | Tell it about your business: what you sell, price, who buys, monthly revenue, where customers come from, biggest problem |
| `/business` | Show what it knows about your business |
| `/new` | Start a new conversation (keeps your business description) |
| `/help` | How to use it |

Anything else you send is a question for the coach.

## Set it up (about 10 minutes)

1. **Get a Claude API key.** At [console.anthropic.com](https://console.anthropic.com), create a key and add credit.
2. **Make the Telegram bot.** In Telegram, message **@BotFather**, send `/newbot` and follow the steps. Copy the token it gives you. Make a new bot rather than reusing edge-finder's.
3. **Deploy on Render.** The repository's `render.yaml` already includes a `business-coach` worker. In Render, open the Blueprint and click **Sync** (or create it with **New > Blueprint**). When asked, paste in `ANTHROPIC_API_KEY` and `TELEGRAM_COACH_TOKEN`. Leave `TELEGRAM_COACH_CHAT_IDS` empty for now.
4. **Let yourself in.** Message your new bot. It replies "This coach is private. Your chat ID is 123456789". In Render, set `TELEGRAM_COACH_CHAT_IDS` to that number. The service restarts.
5. Send `/business` with your business description, then ask your first question.

Only chat IDs listed in `TELEGRAM_COACH_CHAT_IDS` get answers, so nobody else can run up your API bill. To add more people, separate their IDs with commas.

**Costs:** the Render worker is the Starter plan plus a 1 GB disk, about $7–8 a month. Claude bills per message. A typical question costs a few pence, and more when it searches the web or writes long plans.

## Run it on your computer

```bash
cd business-coach
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run chat                       # chat in the terminal
TELEGRAM_COACH_TOKEN=... TELEGRAM_COACH_CHAT_IDS=... npm start   # run the Telegram bot
```

## Settings

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | – | Claude API key (required) |
| `TELEGRAM_COACH_TOKEN` | – | Bot token from @BotFather (Telegram mode) |
| `TELEGRAM_COACH_CHAT_IDS` | – | Comma-separated chat IDs allowed to use the bot |
| `COACH_DATA_DIR` | `data` | Where conversations and your business description are saved |
| `COACH_MODEL` | `claude-opus-5-5` | Claude model |
| `COACH_EFFORT` | `high` | How hard it thinks: `low`, `medium`, `high`, `xhigh`, `max` |

To change how the coach thinks or talks, edit `src/prompt.js`. Run the tests with `npm test`.
