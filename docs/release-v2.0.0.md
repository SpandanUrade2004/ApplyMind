# ApplyMind v2.0.0

**Your saved data carries over.** Profile, answers, applications, resumes, settings and API keys open as they were. No new Chrome permissions are needed. A backup first is still a good idea: Settings, then Export backup.

This version is a full redesign, and it is stricter about what the AI may say in your name.

## New

- **Review one by one.** The side panel takes you through what needs you, scrolls the page to each field, and offers the form's own options. Enter accepts, E edits, the arrows move.
- **One look for every form.** One small mark per field, in the popup, the side panel and the Tracker: green is filled, yellow is check it, hollow red needs you. The shapes differ too, so colour is never the only sign. The same marks are on the job page.
- **Home** shows follow-ups due today, what your profile is missing and your latest applications.
- **Tracker:** a calmer table, details in a drawer, status history, and applications you add by hand.
- **Profile:** a list of sections with what is missing, tags, date pickers and reordering. A resume PDF is added item by item, and leaving with unsaved edits asks first.
- **Answer bank:** filters, and suggestions when two answers look like the same question.
- **Resumes:** previews, and a comparison that marks the changed words.
- **What was sent:** grouped by form, with the details that were held back marked.
- **Quick search** with <kbd>⌘</kbd> <kbd>K</kbd> or <kbd>Ctrl</kbd> <kbd>K</kbd>.
- **Dark mode**, small windows, 200% zoom and full keyboard use.

## Better answers

- **Honest drafts.** An AI draft may only state skills, numbers and claims that are in your profile. Others are refused, with the reason. You can ask for another, shorter or longer draft.
- **Answers that follow from your profile.** Citizenship, age, time zone and similar questions get a suggestion to check. "India", "Indian" and "IND (+91)" count as the same answer.
- **Long dropdowns** that load while you type, such as country codes, are searched until your option appears.
- **Faster:** plain boxes fill first, and saved answers no longer wait for the AI.

## Fixed

- After switching jobs without a page reload, drafts used the earlier job's description.
- A score that was never entered was filled in as 0 after a resume import.
- The popup could stay on "Filling…" after a reload.
- Deleting an application or answer by mistake can be undone.

## Install or update

Download `applymind-2.0.0-chrome.zip` below and unzip it. In `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose the unzipped folder. If you already have ApplyMind, replace the files in its folder and click its reload button: your data stays. Setup steps are in the [README](https://github.com/SpandanUrade2004/ApplyMind#set-up).

## Known limits

- Filling, the side panel and the Tracker have been used on real applications. The new Profile, Answer bank, Resumes, Insights and Settings pages have only been tested with sample data so far. If something looks wrong, please open an issue.
- Naukri, foundit and Workday have no special support yet.
- Dropdowns that open from a plain button are not searched yet. They are left for you.
- The button for multi-step forms has been tested on practice pages, not yet on a real multi-step form.
- AI features need your own API key or a local model. The prompts were tested on one model only (`openai/gpt-oss-120b` on Groq: 56 of 56 test cases).
