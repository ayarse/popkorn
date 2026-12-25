#!/usr/bin/env node
/**
 * Unified CLI over the lottie/svg conversion cores. Format is picked from the
 * file extension (.json → lottie, .svg → svg) — same dispatch the demo's Import
 * button uses — so there's no --from flag to restate what the extension says.
 *
 *   popkorn-convert <in.json|in.svg> [-o out.css] [--validate]
 *   popkorn-convert --batch <dir>   # walks by extension, prints a report
 *
 * In this repo, run it as `bun packages/popkorn-converters/src/cli.ts`.
 *
 * Node/Bun-only (fs, path, process) — kept out of the *2popkorn.ts cores so they
 * stay importable from browser code (the demo's Lottie/SVG import).
 */
import {
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as figma from "./figma2popkorn.js";
import * as lottie from "./lottie2popkorn.js";
import * as svg from "./svg2popkorn.js";

type Format = {
  mod: { Converter: new () => any; validate: (css: string) => string[] };
  parse: (raw: string) => unknown;
  take: (name: string) => boolean;
};

// Both `.figma.json` and `.json` share the `.json` extension, so format is
// picked by filename (most specific first), not by extname alone. Every core
// shares the Converter/validate contract shape, so a format is just: which
// module, how to parse input, which files to pick up in --batch.
const FORMATS: Format[] = [
  {
    mod: figma,
    parse: (raw) => JSON.parse(raw),
    take: (name) => name.endsWith(".figma.json"),
  },
  {
    mod: lottie,
    parse: (raw) => JSON.parse(raw),
    take: (name) =>
      name.endsWith(".json") &&
      !name.endsWith(".figma.json") &&
      !name.endsWith("-meta.json"),
  },
  {
    mod: svg,
    parse: (raw) => raw,
    take: (name) => name.endsWith(".svg"),
  },
];

function formatFor(path: string) {
  const name = path.toLowerCase();
  const fmt = FORMATS.find((f) => f.take(name));
  if (!fmt) {
    console.error(
      `unsupported input: ${path} (expected .figma.json, .json or .svg)`,
    );
    process.exit(1);
  }
  return fmt;
}

function convertFile(
  path: string,
  symbols = false,
): {
  css: string;
  warnings: string[];
  blocked: Set<string>;
} {
  const fmt = formatFor(path);
  const c = new fmt.mod.Converter();
  const css = c.convert(fmt.parse(readFileSync(path, "utf8")), { symbols });
  return { css, warnings: c.warnings, blocked: c.blocked };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (FORMATS.some((f) => f.take(name.toLowerCase()))) out.push(p);
  }
  return out;
}

function runBatch(dir: string, symbols: boolean) {
  const files = walk(dir).sort();
  let clean = 0,
    warn = 0,
    blockedCount = 0,
    failed = 0;
  const blockerTally = new Map<string, number>();
  const rows: string[] = [];

  for (const f of files) {
    const rel = f.slice(dir.length + 1);
    let res: ReturnType<typeof convertFile>;
    try {
      res = convertFile(f, symbols);
    } catch (e: any) {
      failed++;
      rows.push(`  FAIL      ${rel}  (${e.message})`);
      continue;
    }
    const errors = formatFor(f).mod.validate(res.css);
    const blocked = [...res.blocked];
    for (const b of blocked)
      blockerTally.set(b, (blockerTally.get(b) || 0) + 1);

    if (errors.length) {
      failed++;
      rows.push(`  FAIL      ${rel}  validate: ${errors[0]}`);
    } else if (blocked.length) {
      blockedCount++;
      rows.push(`  BLOCKED   ${rel}  [${blocked.join("; ")}]`);
    } else if (res.warnings.length) {
      warn++;
      rows.push(`  WARN      ${rel}  (${res.warnings.join("; ")})`);
    } else {
      clean++;
      rows.push(`  CLEAN     ${rel}`);
    }
  }

  console.log(rows.join("\n"));
  console.log("\n" + "-".repeat(60));
  console.log(
    `total ${files.length}: clean ${clean}, warn ${warn}, blocked ${blockedCount}, failed ${failed}`,
  );
  if (blockerTally.size) {
    console.log("\ntop blockers:");
    [...blockerTally.entries()]
      .sort((a, b) => b[1] - a[1])
      .forEach(([k, v]) => {
        console.log(`  ${v}x  ${k}`);
      });
  }
  return failed;
}

function main() {
  const argv = process.argv.slice(2);
  const doValidate = argv.includes("--validate");
  // Lottie only: write large repeated parts once, as @define symbols.
  const symbols = argv.includes("--symbols");
  const batchIdx = argv.indexOf("--batch");
  if (batchIdx >= 0) {
    const dir = argv[batchIdx + 1];
    if (!dir) {
      console.error("--batch requires a directory");
      process.exit(1);
    }
    // Batch already validates every file (parse + buildSceneGraph); a FAIL row
    // is a conversion or validation error. Exit nonzero so CI/gates catch it.
    const failed = runBatch(dir, symbols);
    if (failed > 0) process.exit(1);
    return;
  }

  const positional = argv.filter(
    (a, i) => !a.startsWith("-") && argv[i - 1] !== "-o",
  );
  const input = positional[0];
  if (!input) {
    console.error(
      "usage: popkorn-convert <in.json|in.svg> [-o out.css] [--validate] [--symbols]",
    );
    console.error(
      "       popkorn-convert --batch <dir> [--symbols]   (report only)",
    );
    process.exit(1);
  }
  let converted: ReturnType<typeof convertFile>;
  try {
    converted = convertFile(input, symbols);
  } catch (e: any) {
    console.error(`${input}: ${e.message}`);
    process.exit(1);
  }
  const { css, warnings, blocked } = converted;

  // --validate is a report-only mode: it converts, checks the result, and prints
  // a report — it never emits CSS (no stdout dump, no -o write). Exits nonzero
  // when the converted CSS fails to parse/build.
  if (doValidate) {
    for (const w of warnings) console.error(`warning: ${w}`);
    for (const b of blocked) console.error(`blocked: ${b}`);
    const errors = formatFor(input).mod.validate(css);
    if (errors.length) {
      for (const e of errors) console.error(`validate error: ${e}`);
      process.exit(1);
    }
    console.error("validate: ok");
    return;
  }

  const oIdx = argv.indexOf("-o");
  const outPath = oIdx >= 0 ? argv[oIdx + 1] : null;
  if (outPath) {
    writeFileSync(outPath, css);
    console.error(`wrote ${outPath}`);
  } else process.stdout.write(css);

  for (const w of warnings) console.error(`warning: ${w}`);
  for (const b of blocked) console.error(`blocked: ${b}`);
}

// Only run the CLI when executed directly; npm starts it through a symlink.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
)
  main();
