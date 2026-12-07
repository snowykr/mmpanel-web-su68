# Deployment

SU68 Studio is a static site. The visitor's browser talks to the keyboard over WebHID, and WebHID needs HTTPS, which Vercel provides. Vercel's Git integration deploys `main` as production and `develop` as a preview. Production is <https://su68-driver.vercel.app/>.

## Branch rule

`vercel.json` sets `git.deploymentEnabled` to `{"**": false, "main": true, "develop": true}`, so pushes to feature branches and their pull requests are not deployed. The rule lives in the repository, so a branch that edits its own `vercel.json` can turn its deployment back on. It keeps routine feature pushes from deploying; it is not an access control.

Vercel deploys a push to `main` or `develop` as soon as it arrives, whether or not CI passes. The repository ruleset on `develop` and `main` is what keeps an untested commit off those branches: changes arrive only through a pull request, merged with a merge commit, after Check, Test and Browser pass.

## Build settings

`vercel.json` sets the framework (Vite), the install command (`npm ci --ignore-scripts`), the build (`npm run build`) and the output directory (`web/dist`). Node 22 comes from `engines.node` in `package.json`. It also sends `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` and a `Permissions-Policy` that allows WebHID only on the site itself.

## One-time setup

1. In the Vercel dashboard, **Add New → Project** and import this GitHub repository. Keep the detected settings; `vercel.json` overrides them.
2. Under **Settings → Git**, keep `main` as the production branch.
3. Deploy. `main` is served at the project's production domain; each `develop` push gets a preview URL, shown on its deployment page. A stable address for `develop` can be assigned as a domain of the project (not yet tried).
4. Check the branch rule once: push a feature branch and confirm that Vercel creates no deployment for it, and that a push to `develop` does.

Observed after the project was imported on 2026-12-07:

- **`main`:** its merge `8f58fcc` got a Vercel deployment. Production serves it at <https://su68-driver.vercel.app/> with all four headers above.
- **`develop`:** the merge of #22 (`eb63a84`) got a Vercel deployment.
- **Feature branches:** a push of `docs/deploy-url`, a branch name with a slash, got no Vercel status and no deployment within 2.5 minutes.
