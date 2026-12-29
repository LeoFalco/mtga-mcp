---
name: pr-create
description: Opens a GitHub pull request for the current branch of mtga-mcp after the checks and a code review pass. Use when the user asks to open, create or send a PR, or to push the branch for review.
---

# Open a pull request

Follow these steps in order. Stop and report if one fails.

1. Make sure the work is on a branch other than `main`. If it is on `main`, create a
   branch first (`fix/...`, `feat/...`, `docs/...`, `chore/...`).
2. Make sure the working tree is clean and every change is committed. Commit messages
   follow AGENTS.md: English, plain words, no arrows or check marks.
3. Run `bun run check` (lint, type check, tests). Do not continue while it fails.
4. Run the `/code-review` skill on the branch against `main`. Fix what it finds, or list
   the findings left open in the PR description.
5. Check for an open PR on the same branch:
   `gh pr list --head <branch> --state open`. If one exists, ask the user whether to
   push to it or open another one.
6. Push: `git push -u origin <branch>`.
7. Open the PR with `gh pr create --base main --title <title> --body-file <file>`:
   - Title: a conventional commit summary in English, like the commit messages.
   - Body, in English: a short Summary of what changed and why, a Testing section with
     what was run (`bun run check`, any live read-only probe), and the open review
     findings, if any.
   - Never put tokens, client secrets, doorbell codes, e-mails or other account data in
     the title or body.
8. End the reply with the full PR URL on its own line.
