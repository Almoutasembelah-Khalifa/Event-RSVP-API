# Working rules for Claude

## Git
- Never run git commands that change the repository (`init`, `add`, `commit`, `branch`, `merge`, `push`). Write out the exact commands, one per `bash` code block, and I copy and run them myself. Read-only commands such as `git status` and `git diff` are fine.

## Files
- Keep every doc, report and note inside this project folder. Don't write project files or notes to `~/.claude`.
