#!/usr/bin/env bun
// Make the workspace manifests publish-ready, `npm stage publish` each package
// whose version has no tag yet, then restore the dev manifests. Two rewrites
// npm won't do for us:
//
//   1. publishConfig field-overrides (main/types/exports -> ./dist). Dev keeps
//      main/types/exports on ./src so the repo runs build-free; pnpm/yarn apply
//      `publishConfig` at publish time, but npm and bun don't, so we splice it
//      onto the manifest ourselves.
//
//   2. workspace:* deps -> real versions. npm ships `workspace:*` verbatim ->
//      the tarball can't be installed, so we resolve it here.
//
// Both edits are reverted with `git checkout` afterward, so the working tree
// keeps its src-pointing dev manifests.
// NOTE: git-checkout restore; if you add non-tracked manifest edits, revisit.
import { $ } from "bun";

// Derived, not hand-listed — a hand-listed set silently skips new packages.
const PKGS: string[] = [];
// name -> version for every workspace package, to resolve `workspace:` ranges.
const versions: Record<string, string> = {};
for await (const path of new Bun.Glob("packages/*/package.json").scan(".")) {
  const { name, version, private: isPrivate } = await Bun.file(path).json();
  if (name && version) versions[name] = version;
  if (!isPrivate) PKGS.push(path);
}
PKGS.sort();

// workspace:*  -> "1.2.3"   |   workspace:^ -> "^1.2.3"   |   workspace:^1.2.3 -> "^1.2.3"
function resolveRange(range: string, version: string): string {
  const spec = range.slice("workspace:".length);
  if (spec === "" || spec === "*") return version;
  if (spec === "^" || spec === "~") return spec + version;
  return spec;
}

for (const path of PKGS) {
  const pkg = await Bun.file(path).json();
  if (pkg.publishConfig) Object.assign(pkg, pkg.publishConfig);
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[field];
    for (const name in deps) {
      if (typeof deps[name] === "string" && deps[name].startsWith("workspace:") && versions[name]) {
        deps[name] = resolveRange(deps[name], versions[name]);
      }
    }
  }
  // devDeps aren't installed transitively; drop workspace refs rather than
  // resolving them — some point at private packages that aren't on npm.
  for (const name in pkg.devDependencies) {
    if (String(pkg.devDependencies[name]).startsWith("workspace:")) delete pkg.devDependencies[name];
  }
  await Bun.write(path, JSON.stringify(pkg, null, 2) + "\n");
}

// --dry-run <dir>: pack the same transformed manifests instead of publishing.
const dryRun = process.argv.indexOf("--dry-run");
try {
  if (dryRun !== -1) {
    const out = Bun.pathToFileURL(process.argv[dryRun + 1] ?? "dry-run-packs").pathname;
    await $`mkdir -p ${out}`;
    for (const path of PKGS) await $`bun pm pack --destination ${out}`.cwd(path.replace("/package.json", ""));
  } else {
    // Staged, not published: each version waits in npm's queue for a maintainer's 2FA approval.
    for (const path of PKGS) {
      const { name, version } = await Bun.file(path).json();
      const tag = `${name}@${version}`;
      // The pushed tag marks a version as staged, so later runs on main skip it.
      // NOTE: a rejected stage keeps its tag; delete the remote tag to stage that version again.
      if ((await $`git ls-remote --tags origin refs/tags/${tag}`.text()).trim()) continue;
      await $`npm stage publish --access public`.cwd(path.replace("/package.json", ""));
      await $`git tag ${tag}`;
      await $`git push origin refs/tags/${tag}`;
      // Release notes are this version's CHANGELOG section, as changesets writes them.
      const log = await Bun.file(path.replace("package.json", "CHANGELOG.md")).text();
      const notes = log.split(/^## /m).find((part) => part.startsWith(`${version}\n`))?.slice(version.length).trim();
      await $`gh release create ${tag} --title ${tag} --notes ${notes || tag} --verify-tag`;
    }
  }
} finally {
  await $`git checkout -- ${PKGS}`;
}
