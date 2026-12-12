# ReviewDesk 2

ReviewDesk reviews a code snippet, a group of source files, a GitHub pull request or a repository snapshot. Start with the C++ example to see a bug, fix it, then compare the two reviews. The built-in checks work without a GitHub account or an AI model.

## Start the app

Use Node.js 24. Extract the project first and open the ReviewDesk folder. The app uses built-in Node modules and does not require `npm install`.

Double-click **Start-ReviewDesk.cmd**. Keep the terminal window open. If the browser does not open automatically, visit [ReviewDesk on this laptop](http://127.0.0.1:4173/). Press **Ctrl+C** in that window to stop the server.

Or run the following from the directory containing package.json.

    node server/local.mjs --open

## Try a two-minute demo

1. Choose **Load C++ example** and **Run review**. Click the warning on line 3. When `i == nums.size()`, `nums[i]` reads past the last element. For an empty vector, the first read is already invalid.
2. Open **Complexity & fixes**. A single pass takes O(n) time. The vector is passed by reference, so the running sum uses O(1) extra space.
3. Open **Test cases**. Try an empty vector, `[7]` and `[2147483647, 1]`. The sums should be 0, 7 and 2147483648. The last result needs more than a signed 32-bit integer.
4. In **Ask about code**, try `Explain line 3` and `What is the time complexity?`.
5. Change `i <= nums.size()` to `i < nums.size()` and run the review again. Compare the warning counts in **Quality**. Open a bar or go to **Review history** to return to the original code.

The estimates use visible patterns in the code. Hidden calls, missing context and recursion can affect the answer. ReviewDesk generates test inputs and suggested checks. It never executes submitted code.

## Review your own project

| Input | What to supply | What the review covers |
|---|---|---|
| Paste code | C++, C, JavaScript, TypeScript or Python | One snippet with numbered lines |
| Paste diff | Output of `git diff` or `git diff --staged` | Changed lines and surrounding context |
| GitHub PR | Public pull request URL | Up to 40 changed files with usable patches |
| Local files | Up to 40 source files | Per-file findings and detected dependencies |
| Repository | Public GitHub repository URL | Up to 12 small source files from one commit, prioritizing non-test files |

The review budget is 2,000 lines and 120,000 characters. Check the skipped-file count before drawing conclusions. Use **Local files** to target files that a repository scan skipped.

Open **Account** to register a local username with a password of 10–128 characters. Local accounts, GitHub accounts and the shared guest workspace have separate histories. Each keeps the newest 40 reviews. The local SQLite database in `data` includes source text. Protect that folder and exclude it from any portfolio upload. The standalone HTML edition keeps reviews in memory until you close or reload the tab.

## Enable optional integrations

To configure the Windows app, copy `config.example` to `.env` beside `package.json` once. Edit `.env` locally and restart the app after changes. Keep secrets out of the repository, screenshots and chat.

### AI review and chat

Built-in checks use rules. To get model-generated answers, select **On-device AI** in a browser with a supported model, or use a local Ollama model. With Ollama installed and running, download a coding model in PowerShell.

    ollama pull qwen2.5-coder:1.5b

Set `OLLAMA_MODEL=qwen2.5-coder:1.5b` in `.env` and restart ReviewDesk. The server sends the selected code and limited related context to the local model. For the manual ChatGPT option, inspect the copied prompt and remove anything confidential before sharing it.

### GitHub login

Create a GitHub OAuth App with `http://127.0.0.1:4173` as its homepage and `http://127.0.0.1:4173/api/auth/callback` as its callback. If you change the port, update both URLs. Put the app credentials in `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.env`. Restart the server and use **Account** to sign in.

Leave `GITHUB_COMMENTS=false` for sign-in only. Enabling it requests the broader `public_repo` permission. To use that option, restart and sign in again, then review a public PR, inspect the destination and preview, and approve only the text you want to post under your username.

### Automatic PR reviews

1. In a repository you control, add the workflow from **Automation** as `.github/workflows/reviewdesk.yml` on the default branch. Check that Actions is enabled.
2. Open or update a pull request. Read the **ReviewDesk** run summary for the automatic rule checks. This first step has read-only permissions.
3. To post as the GitHub Actions bot, run the workflow manually on the default branch. Enter the PR number, the reviewed head commit and the approval fingerprint from the summary. A new commit or changed report requires a fresh review.

## Explain the engineering in an interview

Follow a single request from `public/ui.js` to `server/local.mjs` and `src/service.mjs`. Show how `src/engine.mjs` attaches a finding to a line and how `src/storage.mjs` scopes the record to its owner. Use `src/insights.mjs` to explain why the time estimate is approximate. Finish by showing how the posting step checks the approved text and current commit.

From the project folder, use these commands to run the included tests and rebuild the portable HTML edition.

    node --test
    node scripts/build.mjs

The generated file is `dist\ReviewDesk.html`. For a demo with persistent history, start the Windows app.
