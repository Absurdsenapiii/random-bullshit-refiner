# Example inputs

Everything in this folder is **entirely fictional**. Names, employers, schools,
phone numbers and email addresses were made up for testing and demonstration.
Any resemblance to real people or organisations is coincidental.

| File | What it is |
| --- | --- |
| `candidate-riley-notes.txt` | Messy, informal notes about a warehouse worker's background. Load it with "Load fictional example" in step 1. |
| `candidate-sam-old-resume.md` | A previous résumé in Markdown, with placeholder contact details. Upload it as a file. |
| `job-logistics-coordinator.txt` | A fictional entry-level job advert that matches Riley's notes. |
| `job-with-prompt-injection.txt` | A job advert containing hostile instructions aimed at the AI. RBR should flag it and ignore the instructions. |

The automated tests in `tests/` use these same kinds of synthetic inputs and a
mock provider, so they never send real personal information anywhere.
