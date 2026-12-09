# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations; it infers this repository from the Git remote.

## Conventions

- Create an issue with `gh issue create --title "..." --body "..."`.
- Read an issue with `gh issue view <number> --json number,title,body,labels,comments`.
- List issues with `gh issue list --state open`; add label/state filters as needed.
- Comment with `gh issue comment <number> --body "..."`; edit labels with `gh issue edit <number> --add-label "..."` or `--remove-label "..."`.
- Use GitHub's native issue dependencies for blockers (`gh issue edit <child> --add-blocked-by <blocker>` where supported). Otherwise, put `Blocked by: #<number>` near the top of the issue body. A ticket is unblocked when every blocker is closed.
- Close an issue with `gh issue close <number>` after documenting the resolution in a comment.
- File issues only in this repository, not in `mattpocock/skills`.

## Pull requests as a triage surface

**PRs as a request surface: no.** External pull requests are not included in the triage queue by default.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it with `gh issue view <number>`.
