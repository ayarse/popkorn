import { parse, registerPopkornPlayer, RenderLoop } from "../../packages/popkorn-player/src/index.ts";
import { GrainGpu } from "../../packages/popkorn-player/src/renderer/grain-gpu.ts";
import dissolve from "../popkorn/18-particles--dissolve.css" with { type: "text" };
import embers from "./embers.css" with { type: "text" };
import fireworks from "./fireworks.css" with { type: "text" };
import sand from "./sand.css" with { type: "text" };
import waveGrid from "./wave-grid.css" with { type: "text" };

const DEMOS: Record<string, string> = { sand, dissolve, embers, "wave-grid": waveGrid, fireworks };
const COUNTS = [1000, 12_000, 20_000, 40_000, 60_000, 120_000, 200_000, 500_000, 1_000_000, 2_000_000];
const $ = <T extends Element>(s: string) => document.querySelector(s) as T;

// Time every frame's scene work and paint, from outside the player.
const frames: number[] = [];
const stamps: number[] = [];
const proto = RenderLoop.prototype as any;
for (const name of ["draw", "renderFrame", "drawFrame"]) {
  const real = proto[name];
  if (typeof real !== "function") continue;
  proto[name] = function (...a: unknown[]) {
    const t = performance.now();
    const r = real.apply(this, a);
    frames.push(performance.now() - t);
    stamps.push(t);
    if (frames.length > 60) { frames.shift(); stamps.shift(); }
    return r;
  };
  break;
}
registerPopkornPlayer();

const player = $<any>("popkorn-player");
const src = $<HTMLTextAreaElement>("#src");
const count = $<HTMLSelectElement>("#count");
const COUNT = /(\n\s*count:\s*)(\d+)/;
count.append(...COUNTS.map((n) => new Option(n.toLocaleString("en"), String(n))));

function apply(): void {
  frames.length = stamps.length = 0;
  try {
    const bad = parse(src.value).diagnostics;
    $("#error").textContent = bad.map((d) => d.message).join("; ");
    player.source = src.value;
    count.value = src.value.match(COUNT)?.[2] ?? "";
  } catch (e) {
    $("#error").textContent = (e as Error).message;
  }
}
function show(name: string): void {
  for (const b of document.querySelectorAll("#demos button"))
    b.setAttribute("aria-pressed", String(b.textContent === name));
  src.value = DEMOS[name];
  history.replaceState(null, "", `#${name}`);
  apply();
}
for (const name of Object.keys(DEMOS)) {
  const b = document.createElement("button");
  b.textContent = name;
  b.onclick = () => show(name);
  $("#demos").append(b);
}
const gpu = $<HTMLSelectElement>("#gpu");
gpu.onchange = () => {
  GrainGpu.enabled = gpu.value === "gpu";
  frames.length = stamps.length = 0;
};
src.oninput = apply;
count.onchange = () => {
  src.value = src.value.replace(COUNT, `$1${count.value}`);
  apply();
};
setInterval(() => {
  if (frames.length < 5) return;
  const mid = [...frames].sort((a, b) => a - b)[frames.length >> 1];
  const fps = (1000 * (stamps.length - 1)) / (stamps[stamps.length - 1] - stamps[0]);
  $("#stats").textContent = `${mid.toFixed(1)} ms on the CPU per frame, ${fps.toFixed(0)} fps`;
}, 500);
show(location.hash.slice(1) in DEMOS ? location.hash.slice(1) : "sand");
