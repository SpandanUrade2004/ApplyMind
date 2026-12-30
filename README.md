# ApplyMind

A Chrome extension that fills job application forms from your own profile, remembers your answers, and tailors your resume honestly. Everything stays in your browser, and **you always click Submit yourself.**

![ApplyMind reads a job description, tailors a resume and fills the form](docs/demo.gif)

*The demo uses a made-up profile, a made-up job and a fake AI server.*

## What it does

- **Fills forms.** Name, contact details, education, CTC, notice period, relocation and more, including Indian formats: LPA or monthly ₹, CGPA or percentage, 10th and 12th marks. Green means filled, yellow means check it, red means it needs you. The side panel then takes you through the open ones, one by one. **Revert all** puts everything back.
- **Keeps up with multi-step forms.** After your first Fill, a small button appears next to new questions as the form shows them. Nothing is filled until you click it.
- **Learns your answers.** Answer a question once, and a differently worded version of it on another site is filled or suggested. Matching runs on your computer. A guard stops lookalikes: "current CTC" never fills "expected CTC".
- **Drafts open answers.** "Why this role?" gets a draft from your real projects and experience for you to edit. A draft that claims a skill, number or achievement your profile doesn't have is refused. An answer written for one company is never pasted into another company's form.
- **Shows how well you match a job.** Pin a job description to get a score, the skills you have, and the skills to learn.
- **Tailors your resume honestly.** The AI may only reword your bullets. A local check refuses any rewrite that adds a skill, number, company or claim the bullet doesn't back up. You accept each change, then download a one-column, ATS-friendly PDF.
- **Tracks applications.** Table and kanban views, notes, follow-up dates, status history, a warning before you apply twice, and insights in plain sentences. Press <kbd>⌘</kbd> <kbd>K</kbd> or <kbd>Ctrl</kbd> <kbd>K</kbd> to find anything.

![The Tracker: each application with its status, the marks of its form and the follow-up date (sample data)](docs/tracker.png)

<details>
<summary>Insights page (sample data)</summary>

![Insights: what changed in the last 4 weeks, applications per week, response rates and skills to learn](docs/insights.png)

</details>

## What it will never do

Submit a form, apply in bulk, click through LinkedIn Easy Apply, tick a consent box, or add a skill you don't have to your resume.

## Supported sites

| Site | Status |
|---|---|
| Internshala, Google Forms | Tested on saved real pages |
| Greenhouse, Lever, Ashby | Tested on live job pages (filled and reverted, never submitted) |
| Naukri, foundit, Workday and others | General form reading only, no special support. On sites that aren't listed, click the ApplyMind icon first. |

On Greenhouse, **Revert all** cannot empty the Country box, because the site has no way to clear it. ApplyMind tells you when that happens.

## Install

You need Chrome, [Node.js](https://nodejs.org) 22 or newer and [pnpm](https://pnpm.io).

```bash
git clone https://github.com/SpandanUrade2004/ApplyMind.git
cd ApplyMind
pnpm install
pnpm build
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `.output/chrome-mv3` folder. (It is hidden in Finder: press <kbd>⌘</kbd> <kbd>Shift</kbd> <kbd>.</kbd> to show it.)

### Set up

1. **Profile.** In the dashboard, open **Profile** and import your resume PDF. You choose what is added, and the section list shows what is still missing. You can also type it in, or copy `data/profile.example.json`, fill it in and import that. Reading more than your name and contact details from a PDF needs the AI from step 2.
2. **AI (optional).** In **Settings**, choose Gemini, OpenAI, Claude, Groq, OpenRouter or your own OpenAI-compatible server (such as Ollama or LM Studio), then add your API key and a fast, cheap model, and click **Test connection**. Without AI, profile fields and saved answers still fill; drafts, job analysis and rewording don't.
3. **Use it.** Open an application form, open the side panel and click **Fill this form**, or press <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>F</kbd> (change it at `chrome://extensions/shortcuts`). The number on the toolbar icon is how many fields still need you.

The first time it matches answers, ApplyMind downloads a small language model (about 25 MB) from Hugging Face. After that, matching works offline.

## Privacy

There is no ApplyMind server. Your data is in your browser, and AI requests go straight to the provider you chose, with your key.

| Data | Sent to the AI? | How it's handled |
|---|---|---|
| Name, email, phone, address, date of birth, gender, links | Never | Filled locally by rules. Every request is checked, and stopped if any of these slip in. |
| Skills, projects, experience | Only what one task needs | For example one bullet and its allowed keywords, never your whole profile |
| Resume PDF you import | Yes, once, with contact details removed | Your name and contact details are read locally |
| Past answers | Only ones related to an open question | Your name becomes `{NAME}`, the company `{COMPANY}` |
| Job descriptions and form questions | Yes | Text from the job page, with emails, phone numbers and links removed |
| Passwords, one-time codes, card details | Never | Not read, filled or saved. Aadhaar, PAN, passport and bank numbers are never saved either. |
| API key | Only to its own provider | Kept in Chrome's local extension storage. It isn't encrypted, so malware on your computer could read it. |

**What was sent** in the dashboard shows the exact text of every request, by form, with the details that were held back marked:

![What was sent: a job description as the AI received it, with an email address replaced by {EMAIL}](docs/what-was-sent.png)

This is minimal and transparent, not anonymous: details of your work can still identify you. Free AI tiers may use your prompts to improve their products (Google says this about Gemini's free tier), so a paid tier is better for real applications. Set a spending limit on your key.

## Development

```bash
pnpm dev              # live reload
pnpm typecheck
pnpm test             # unit tests
pnpm test:e2e         # builds, then runs the extension in Chromium on saved forms, with accessibility checks
pnpm demo             # records docs/demo.gif and the pictures again
```

`pnpm exec playwright install chromium` is needed once before the browser tests. To check a model's answers against the test cases, set `TEST_API_KEY` and run `pnpm test:models --provider groq --model <model id>`.

Built with [WXT](https://wxt.dev), React, TypeScript, Dexie, the Vercel AI SDK and Transformers.js. Decisions about what fills, matches, scores and passes the honesty check are plain, tested TypeScript; the AI only runs small, fixed prompts from [`lib/prompts/`](lib/prompts). The full design is in [CLAUDE.md](CLAUDE.md).

To add a site, see the adapters in [`lib/sites/`](lib/sites) and the [fixture notes](tests/fixtures/README.md).

## License

[Apache-2.0](LICENSE)
