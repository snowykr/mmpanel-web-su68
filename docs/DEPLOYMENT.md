# Deployment

SU68 Studio is a static site. The visitor's browser talks to the keyboard over WebHID, and WebHID needs HTTPS, which Vercel provides. Only `main` (production) and `develop` (preview) are deployed. The CI workflow does it, after Check and Test pass on a push to one of those branches.

## Why CI deploys, not Vercel's Git integration

A branch could change its own `vercel.json`. With Vercel's Git integration connected, a feature branch could therefore switch its own preview deployment back on. So the integration stays disconnected. `vercel.json` also sets `git.deploymentEnabled` to `false`, but that is only a default: if the integration were ever connected, a branch could change it like any other file. Deployment runs in the `deploy` job of `.github/workflows/ci.yml`:

- **Trigger.** It runs only for `push` events, which happen only on `develop` and `main`, and only after `check` and `test` succeed.
- **Credentials.** The Vercel credentials are secrets of two GitHub environments:
  - `production`, whose deployment branch policy admits only `main`;
  - `preview`, whose policy admits only `develop`.

  Under GitHub's documented deployment branch policies, a job from any other ref, including a pull request that edits the workflow, cannot read those secrets. This repository has not tested that claim itself.
- **Steps.** The job runs `vercel pull`, `vercel build` and `vercel deploy --prebuilt`, with `--prod` on `main`. Only `pull` and `deploy` get the token; the install (`npm ci --ignore-scripts`) and the build run without it.
- **CLI pin.** The CLI is pinned to one version (`vercel@68.6.0`) but not to an integrity hash, unlike the SHA-pinned actions.
- **Before setup.** The job runs only when the repository variable `VERCEL_DEPLOY` is `true`. Until then it is skipped, so no deployment is recorded.

## One-time setup

1. **Create the Vercel project without connecting Git.** For example, run `npx vercel@68.6.0 link` in a checkout and create a new project. Its build settings come from `vercel.json`: `npm ci`, `npm run build`, output `web/dist`, Node 22 from `engines.node`. If the dashboard offers to connect the GitHub repository, decline.
2. **Note the IDs.** Read the organization and project IDs from `.vercel/project.json`, which `vercel link` writes and Git ignores.
3. **Create a Vercel access token.**
4. **Check the GitHub environments.** In GitHub, Settings → Environments, `production` should admit only the `main` branch and `preview` only `develop`.
5. **Add the secrets.** In each environment, add `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`.
6. **Turn deployment on.** Set the repository variable `VERCEL_DEPLOY` to `true`.
7. **Optional: a fixed preview address.** Set the repository variable `VERCEL_PREVIEW_ALIAS` (for example `su68-driver-develop.vercel.app`) to alias each `develop` deployment to one stable address.

The next push to `develop` or `main` deploys. The run's environment link shows the URL.
