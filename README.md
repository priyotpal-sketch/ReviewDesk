# ReviewDesk 3

ReviewDesk reviews a code snippet, a group of source files, a GitHub pull request or a repository snapshot. Start with the C++ example to see a bug, fix it, then compare the two reviews. The built-in checks work without a GitHub account or an AI model.

## Start the app

For a quick test, download the [project ZIP](https://github.com/priyotpal-sketch/ReviewDesk/archive/refs/heads/main.zip), extract it and double-click **ReviewDesk.html**. This standalone edition works without a terminal. Reviews last for the current tab. Use **Export Markdown** to keep a report.

For saved reviews and local Ollama support, use Node.js 24. Extract the project first and open the ReviewDesk folder. The app uses built-in Node modules and does not require `npm install`.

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

## Try the harder example

Choose **Load binary search challenge** and **Run review**. The intentionally incorrect [52-line C++ example](examples/ranges.cpp) searches a sorted vector for the first and last occurrence of each target. Its nine findings include two potential overflow notes. Click any finding to jump to its source.

| Lines | What to investigate |
|---|---|
| 10 and 13 | The query loop and the inclusive upper bound can both reach one past the last element. |
| 16 and 31 | Adding the bounds before dividing can overflow. |
| 19 and 34 | After an equal key, the first-match search should continue left and the last-match search should continue right. |
| 42 and 48 | Each condition assigns a constant to a variable. |
| 47 | An inclusive range of equal endpoints has one item. |

For a useful counterexample, search for 2 in [1, 2, 2, 2, 3]. The expected zero-based range is 1 through 3, with three matches. Test an empty array and a target above the maximum too. The regression suite checks a corrected version and expects no matching warnings.

## Review your own project

| Input | What to supply | What the review covers |
|---|---|---|
| Paste code | C++, C, JavaScript, TypeScript or Python | One snippet with numbered lines |
| Paste diff | Output of `git diff` or `git diff --staged` | Changed lines and surrounding context |
| GitHub PR | Public pull request URL | Up to 10 pages of 100 files, with complete text patches |
| Local files | UTF-8 source files or a folder | Per-file findings and detected dependencies |
| Repository | Public GitHub repository URL | Up to 32 source files from one commit, prioritizing non-test files |

### Large inputs

Use **Local files** for large projects. Pasted code and unified diffs work too. The browser switches to a background worker for large inputs, including pasted code over 96,000 characters or 5,000 lines. These thresholds select a processing mode. The streaming scan continues to the end of the source. You can cancel it without discarding the previous review.

- The worker keeps state across chunks, masks comments and quoted text, and resets its assumptions at gaps between diff hunks. It reports changes on added lines. It checks regular expressions in overlapping windows and keeps bounded statement and scope information for C and C++.
- Local files use a byte index every 160 lines. The viewer reads one page at a time. Use **Go to line** or click a finding. Search across finding titles, explanations, paths and line numbers.
- Streamed reports stay in the current tab. Export before leaving the review. For more than 10,000 rule findings, the list and Markdown show the first 10,000. **Export all findings · JSONL** includes every rule detection in discovery order. Complexity estimates and suggested tests use excerpts in this mode.
- Device memory, browser limits, individual line size and processing time still matter. Minified bundles, dependencies, build outputs and unsupported extensions may be excluded. Very long expressions, macros, custom types and cross-function behavior can mislead the checker. A clean scan does not establish correctness.
- Network imports have separate budgets. A GitHub PR accepts about 2 million characters of complete text patches. Repository import reads up to 2 MiB of eligible source from a single commit. GitHub can omit patches or truncate trees. Check the skipped count and choose **Local files** for missing files. Large reports above the saved-record budget stay temporary. Automated PR comments summarize up to 15 findings.

### Command-line streaming

With Node.js 24, open a terminal in the project folder and run the following command. Replace the example with your own file paths to inspect multiple files.

    node scripts/scan.mjs examples/ranges.cpp > findings.jsonl

Each output line is a JSON finding. Counts go to the terminal. This path uses the same checks and reads input line by line without loading a full project into the browser.


Open **Account** to register a local username with a password of 10–128 characters. Local accounts, GitHub accounts and the shared guest workspace have separate histories. Each keeps the newest 40 reviews. The local SQLite database in `data` includes source text. Protect that folder and exclude it from any portfolio upload. The standalone HTML edition keeps reviews in memory until you close or reload the tab.

## Enable optional integrations

To configure the Windows app, copy `config.example` to `.env` beside `package.json` once. Edit `.env` locally and restart the app after changes. Keep secrets out of the repository, screenshots and chat.

### AI review and chat

Built-in checks use rules. To get model-generated answers, select **On-device AI** in a browser with a supported model, or use a local Ollama model. With Ollama installed and running, download a coding model in PowerShell.

    ollama pull qwen2.5-coder:1.5b

Set `OLLAMA_MODEL=qwen2.5-coder:1.5b` in `.env` and restart ReviewDesk. The server sends the selected code and limited related context to the local model. For the manual ChatGPT option, inspect the copied prompt and remove anything confidential before sharing it.

In **Review with AI**, choose **Quick sample** or **All added lines** when a compatible model is available. The latter processes continuous batches with up to two previous fragments for context. Each reply is checked against that batch’s file and line coordinates. Stop a long pass to keep the previous review. Full-pass model findings are temporary and can be exported in Markdown. Large inputs may require many model calls. The manual prompt always uses a sample.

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

Tests exercise corrected and intentionally broken code, source and diff streaming, dense reports, Unicode offsets, GitHub pagination, cross-batch model evidence, cancellation and the standalone build. GitHub and model responses in automated tests are simulated.

The generated file is `dist\ReviewDesk.html`. For a demo with persistent history, start the Windows app.
