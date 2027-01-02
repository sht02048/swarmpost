# Releasing

GitHub Actions stages swarmpost on npm, and a maintainer approves it with 2FA. There is no changelog file: each GitHub Release lists the pull requests that were merged since the one before.

## Versioning

Versions follow [SemVer](https://semver.org), and swarmpost stays on `0.x` for now. npm treats the minor version of a `0.x` package like a major one: `^0.1.0` takes `0.1.5` but not `0.2.0`.

- A release with new features or with a change to what other programs read raises the minor version, such as `0.1.0` to `0.2.0`.
- A release with only fixes raises the patch version, such as `0.1.0` to `0.1.1`.
- What other programs read is the `swarmpost/contract` module: the `--json` outputs, the input and output of every board MCP tool and of the tools that the supervisor runs, and the agent settings. When a change breaks them, also raise `protocol` in `src/contract/protocol.ts`. Programs such as Ganger refuse a swarmpost that speaks another protocol.
- `1.0.0` waits until `protocol` has settled.

There is no release schedule. A maintainer decides when to release and starts **Prepare release** by hand. Agents and Ganger runs do not start a release.

## Make a release

1. In the Actions tab, run **Prepare release** on `main` with the new version, without the `v`, such as `0.2.0`. It raises `version` in `package.json` on the branch `release/v0.2.0` and opens a pull request. The version must be higher than the current one and look like `1.2.3`. Prereleases are not supported.
2. Merge the pull request when CI `check` passes. **Tag release** sees on `main` that the version went up and makes the tag `v0.2.0` on the merge commit.
3. The tag starts **Release**. It checks that the tag matches `package.json` and is on `main`, runs CI on the tagged commit, stages the package that CI built and installed, and makes the GitHub Release.
4. Approve the staged version with 2FA, in the **Staged Packages** tab on npmjs.com or with `npm stage list` and `npm stage approve <stage-id>`. Until then nobody can install it.
5. Update the Homebrew formula in a pull request to [`sht02048/homebrew-tap`](https://github.com/sht02048/homebrew-tap): change `url` and `sha256` in `Formula/swarmpost.rb` to the new tarball, and merge it once its CI, which installs and tests the formula on macOS, passes. npm lists only sha512, so take the `sha256` from `curl -sL <tarball-url> | shasum -a 256`.

When a job fails, fix the cause and use **Re-run failed jobs**. GitHub allows that for 30 days and keeps the package as long. After that, an administrator can push the tag by hand. A version that is on npm cannot be published again, so a mistake in a published version needs a new version.

Running **Release** by hand from the Actions tab is a dry run. It runs CI and `npm stage publish --dry-run`, and stages nothing. It does not check a tag, and it passes even when the trusted publisher is missing. The dry runs use `--force` because npm otherwise refuses one for a version that is already published.

## npm

The repository has no npm token. npm trusts the workflow `release.yml` of this repository ([trusted publishing](https://docs.npmjs.com/trusted-publishers)), and every version that it stages has a provenance statement. The trusted publisher allows only `npm stage publish`, so a workflow cannot make a version public without a maintainer's 2FA. npm checks the name of the workflow that was started, so do not rename `release.yml` or call it from another workflow without changing the trusted publisher.

A trusted publisher can only be added to a package that exists, and npm drops a new one that has not published within two days. The first time, or when the trusted publisher has to be made again:

1. If the package is not on npm yet, claim the name from an up-to-date `main` with a version below the first release. `--no-provenance` is needed because only CI can make a provenance statement:

   ```sh
   pnpm install --frozen-lockfile
   npm login
   npm pkg set version=0.0.0
   npm publish --no-provenance
   git restore package.json
   ```

   If npm stages the new package instead of publishing it, approve it in the **Staged Packages** tab.

2. Add the trusted publisher, in the package settings on npmjs.com or with npm 11.15 or later. Leave `npm publish` off; npm then allows only staged publishing:

   ```sh
   npm trust github swarmpost --repo sht02048/swarmpost --file release.yml --allow-stage-publish
   ```

3. Stage a version through **Release** within two days.

## Release app

A tag or pull request that is made with the `GITHUB_TOKEN` of a workflow does not start other workflows, so **Prepare release** and **Tag release** use a GitHub App. Without it, they stop with an error that points here. To set it up once:

1. Create a GitHub App without a webhook and with the repository permissions **Contents** and **Pull requests**, both read and write. An app that already does this for another repository works too.
2. Install the app on this repository.
3. Create the environment `release-bot` and let only `main` use it:

   ```sh
   gh api --method PUT repos/sht02048/swarmpost/environments/release-bot \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api --method POST repos/sht02048/swarmpost/environments/release-bot/deployment-branch-policies \
     -f name=main -f type=branch
   ```

4. Store the app's ID and private key in it, then delete the local key file:

   ```sh
   gh secret set RELEASE_APP_ID --env release-bot --repo sht02048/swarmpost --body <app-id>
   gh secret set RELEASE_APP_PRIVATE_KEY --env release-bot --repo sht02048/swarmpost < <key>.pem
   ```

If **Tag release** failed because the app was missing, re-run its failed jobs to make the tag.
