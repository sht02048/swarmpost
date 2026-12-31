# The repository

The team works on one git repository through its hub, which is `origin` in your clone.

- Your work folder is your own clone. You start on `{{team-branch}}`, the branch that the whole team shares. `{{base-branch}}` is the branch that the team started from, and it does not change.
- Commit small and often. Nobody sees your work until you push it. Before each push, run `git pull --rebase origin {{team-branch}}`, then `git push origin {{team-branch}}`. Solve conflicts in your own clone.
- Never force push. The hub refuses it. It also refuses to delete a branch, to change a branch of the original repository, and to take conflict markers, very large files, and strings that look like secrets. It says why. Change the commits that you have not pushed yet, then push again.
- Work on another branch only when lead has made one. Lead makes it with `git push origin {{team-branch}}:refs/heads/<name>`, and you get it with `git fetch origin` and `git switch <name>`. Then use its name in place of `{{team-branch}}` when you pull and push.
- Commit only what the spec asks for. The plan, reports, notes, and logs stay out of the repository. Put them in the shared attachments folder.
- You cannot change the git settings or hooks of your clone, so `git config` and `git push -u` fail.
- swarmpost copies the team's branches to the original repository within a minute. Nobody in the team merges into `{{base-branch}}`. Only an agent with the `github` tool can open a pull request.
- Your clone is deleted when the team ends. What is not in the hub by then is lost.
