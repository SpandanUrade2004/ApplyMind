# ApplyMind v1.1.0

**Update if you use v1.0.0.** It could save a password or one-time code you typed on a supported job site as an "answer", in plain text, in your browser's local storage. It was not used in AI prompts. This version stops that and deletes the saved ones. Backup files made with v1.0.0 may still contain them, so make a new backup and delete the old ones.

## Fixed

- Questions that only share a word with your profile are no longer filled. "How would you address a conflict?" got your home address, and a referee's phone number got yours.
- Master's, diploma and single-semester scores no longer get your bachelor's score.
- Rupee amounts are not filled where a form asks for dollars, euros or another currency.
- "C" is no longer matched to "C++" or "C#", and options with commas in them ("Pune, Maharashtra") can be ticked.
- The popup no longer says AI is not set up when you use a local server without a key.

## New

- **Multi-step forms:** after your first Fill, a small button offers to fill new questions as they appear.
- **Ashby** job boards (`jobs.ashbyhq.com`), including Yes / No buttons.
- Yes/no questions such as "Can you join within 15 days?" get a suggestion from your profile.
- Country and phone country code.
- <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>F</kbd> fills the page, and the toolbar icon shows how many fields need you.
- In the side panel, click a question to jump to it, or accept all short suggestions at once.

Chrome may ask you to approve access to `jobs.ashbyhq.com` after the update.

## Install or update

Download `applymind-1.1.0-chrome.zip` below and unzip it. In `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose the unzipped folder. If you already have ApplyMind, replace the files in its folder and click its reload button: your data stays. Setup steps are in the [README](https://github.com/SpandanUrade2004/ApplyMind#set-up).

## Known limits

- Naukri, foundit and Workday have no special support yet.
- The multi-step button has been tested on a practice page, not yet on a real multi-step form.
- AI features need your own API key or a local model. The prompts are the same as in v1.0.0, tested on one model only (`openai/gpt-oss-120b` on Groq).
