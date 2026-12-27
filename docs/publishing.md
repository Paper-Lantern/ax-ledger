# Publishing Guide (Maintainers)

`ax-ledger` is packaged as a zero-dependency Node 18+ ESM CLI and library with no build step.

## CLI Name Note

- The npm package name **`ax-ledger`** is currently unclaimed (check with `npm view ax-ledger` before publishing).
- An unrelated website-auditing package already publishes the bare **`ax`** binary on npm. To avoid collisions when installed globally, `package.json` exposes two bin entries:
  - `npx ax-ledger` (primary unambiguous invocation)
  - `ax` (convenient local alias when the unrelated `ax` package is not installed)
- If the unscoped name `ax-ledger` is claimed before the first release, change `name` in `package.json` to `@paper-lantern/ax-ledger` and update the URL in `.github/workflows/release.yml`.

## Local Tarball Verification

```bash
npm run pack:check
```

`scripts/verify-pack.mjs` runs `npm pack`, confirms only distributable files are included (excluding `eval/`, `examples/`, `test/`, `scripts/`, and `.ax-cache/`), imports the root and every subpath export, and runs the unpacked CLI (`--version`, `--help`, `init`, `check`, `search`, `brief`, `map`) inside a temporary directory.

## GitHub Release Tarball Distribution (Immediate, No npm Registry Required)

Pushing a matching version tag triggers `.github/workflows/release.yml`, which verifies tests/checks/evals/packing and attaches `ax-ledger-<version>.tgz` directly to the GitHub Release (without requiring npm credentials):

```bash
git tag v0.1.1
git push origin v0.1.1
```

Users can then install or run directly from the Release tarball (on npm 12+, which defaults to `allow-remote=none`, pass `--allow-remote=root` or download with `curl` and install the local `.tgz` file):

```bash
npm i -g --allow-remote=root https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.1.1/ax-ledger-0.1.1.tgz
npx --yes --allow-remote=root https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.1.1/ax-ledger-0.1.1.tgz --version
# Or universal local download fallback:
curl -fsSLO https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.1.1/ax-ledger-0.1.1.tgz && npm i -g ./ax-ledger-0.1.1.tgz
```

## Enabling npm Trusted Publishing (OIDC)

1. Confirm the repository hygiene scan passes (`0` private terms, emails, tokens, or absolute local paths) before publishing a public release.
2. Create an environment named `npm` in GitHub repository settings (`Settings -> Environments -> npm`).
3. Configure npm Trusted Publishing on `npmjs.com` for `Paper-Lantern/ax-ledger` pointing to workflow filename `release.yml` (npm expects the filename only, not `.github/workflows/release.yml`) and environment `npm` (the release workflow installs `npm@^11.5.1` because OIDC Trusted Publishing requires `npm >= 11.5.1`).
   - Alternatively, add an automation token as repository secret `NPM_TOKEN` (`.github/workflows/release.yml` supports OIDC provenance cleanly with no `NODE_AUTH_TOKEN` set, and writes `.npmrc` only when `NPM_TOKEN` is non-empty).
4. Set repository variable `NPM_PUBLISH` to `true` (`Settings -> Secrets and variables -> Actions -> Variables`).
5. Push a matching version tag:

```bash
git tag v0.1.1
git push origin v0.1.1
```

You can also trigger `.github/workflows/release.yml` manually via `workflow_dispatch` (default `publish_npm: false` for dry-run builds and tarball inspection).
