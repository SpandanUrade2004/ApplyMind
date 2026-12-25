# ApplyMind v1.1.0 (draft)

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
