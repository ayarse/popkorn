---
name: releasing-popkorn
description: Use when publishing @popkorn/* packages to npm — the changesets release flow, and why scripts/publish.ts exists and must not be simplified away.
---

# Releasing

npm publishing is **changesets** + `.github/workflows/release.yml`: run `bun
changeset`, merge to main, then merge the bot's "Version Packages" PR. That
merge **stages** each new version on npm (`npm stage publish`); nothing is
public until a maintainer approves the stages with 2FA on npmjs.com (package
page, Staged Packages) or `npm stage approve <id> --otp`. Don't `bun run
release` by hand.

Staging replaces `changeset publish` because the CI credentials (trusted
publisher or the stage-only `NPM_TOKEN`) are not allowed to publish directly.
The script pushes a `name@version` git tag right after staging a package, and
skips any package whose tag is already on origin, so re-runs on main don't
stage twice. To stage a version again after rejecting it, delete that remote
tag first.

`scripts/publish.ts` is a bun-specific shim. npm applies neither `publishConfig`
field-overrides nor `workspace:*` resolution. So the script splices each
package's dist-pointing `publishConfig` onto its manifest AND rewrites
`workspace:*` deps → real versions before staging, then `git checkout`s the
src-pointing dev manifests back (dev keeps main/types/exports on `./src` so the
workspace runs build-free; only the published tarball points at `./dist`).
**Don't drop the `workspace:*` rewrite — without it the published tarballs are
uninstallable.** The package set is derived from `packages/*/package.json`
minus `private` ones — never hand-list it; a hand-listed set is how
`@popkorn/converters` shipped 0.1.0–0.2.5 with raw `workspace:*` deps and
`./src` entry points (issue #12). Tests are `bun:test`, so switching to pnpm
(which would delete this shim) isn't worth it.

To check a tarball without publishing: `bun scripts/publish.ts --dry-run <dir>`
runs the same manifest transform, `bun pm pack`s every publishable package into
`<dir>`, then restores the dev manifests.
