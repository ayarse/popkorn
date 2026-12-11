// Popkorn vs minified Lottie JSON sizes: bun tools/measure-sizes.ts <dir>...
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { convertLottie } from "../packages/popkorn-converters/src/index";
import { parse, serialize } from "../packages/popkorn-parser/src/index";

function jsonFiles(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) jsonFiles(p, out);
    else if (f.endsWith(".json")) out.push(p);
  }
  return out;
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
const pct = (saving: number) => `${(saving * 100).toFixed(1)}%`;
const gz = (s: string) => gzipSync(s).length;

for (const dir of process.argv.slice(2)) {
  const files = jsonFiles(dir);
  const raw: number[] = [];
  const zipped: number[] = [];
  const crushedZipped: number[] = [];
  let larger = 0;
  let largerZipped = 0;
  let failed = 0;
  for (const p of files) {
    try {
      const lottie = JSON.stringify(JSON.parse(readFileSync(p, "utf8")));
      const sheet = parse(convertLottie(JSON.parse(lottie)).css);
      const min = serialize(sheet, { minify: true });
      const crushed = serialize(sheet, { crush: true });
      raw.push(1 - Buffer.byteLength(min) / Buffer.byteLength(lottie));
      zipped.push(1 - gz(min) / gz(lottie));
      crushedZipped.push(1 - gz(crushed) / gz(lottie));
      if (Buffer.byteLength(min) > Buffer.byteLength(lottie)) larger++;
      if (gz(min) > gz(lottie)) largerZipped++;
    } catch {
      failed++;
    }
  }
  const n = raw.length;
  console.log(
    `${dir}: ${n} converted, ${failed} failed\n` +
      `  median saving, minified raw:      ${pct(median(raw))} (${larger} of ${n} larger)\n` +
      `  median saving, minified gzipped: ${pct(median(zipped))} (${largerZipped} of ${n} larger)\n` +
      `  median saving, crushed gzipped:  ${pct(median(crushedZipped))}`,
  );
}
