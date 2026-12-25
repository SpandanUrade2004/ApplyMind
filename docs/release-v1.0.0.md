# ApplyMind v1.0.0

The first public release: a Chrome extension that fills job applications from your own profile, remembers your answers and tailors your resume honestly. You always click Submit yourself.

**Highlights**

- Fills forms on Internshala, Google Forms, Greenhouse and Lever, with general support elsewhere
- Understands Indian formats: LPA, monthly ₹, CGPA and percentage, 10th and 12th marks
- Remembers your answers and recognises the same question in other words, on your computer
- Drafts open answers from your real experience, for you to edit
- Match score, skills to learn, and resume rewording that refuses anything your profile doesn't back up
- One-column, ATS-friendly PDF export
- Tracker, insights, backup and restore, and a log of everything sent to the AI

**Install:** download `applymind-1.0.0-chrome.zip` below and unzip it. In `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose the unzipped folder. Setup steps are in the [README](https://github.com/SpandanUrade2004/ApplyMind#set-up).

**Known limits**

- Forms that show one question at a time need a new Fill click for each step
- Naukri, foundit and Workday have no special support yet
- AI features need your own API key or a local model
- The current AI prompts were tested on one model only, `openai/gpt-oss-120b` on Groq (49 of 50 test cases). Other models and providers are supported but may give different results
