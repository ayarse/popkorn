/** One source change: every occurrence of `from` in the scene becomes `to`. */
export type Swap = { rule: string; from: string; to: string };

const applySwaps = (swaps: Swap[]) => (css: string) =>
  swaps.reduce((s, { from, to }) => s.split(from).join(to), css);

/** The lines a swap removes and adds, for showing it as a diff. */
export function diffLines({ from, to }: Swap) {
  const before = from.split("\n").map((l) => l.trim());
  const after = to.split("\n").map((l) => l.trim());
  return {
    removed: before.filter((l) => !after.includes(l)),
    added: after.filter((l) => !before.includes(l)),
  };
}

export const SOLAR_KEY = "hierarchy";
/** Measured from the scene and its Lottie export; demo-steps.test.ts keeps them true. */
export const SOLAR_LINES = 748;
export const SOLAR_SOURCE_SIZE = "24.5 KB";
export const SOLAR_LOTTIE_SIZE = "1.25 MB";

const SOLAR_SWAPS: { prompt: string; swaps: Swap[] }[] = [
  {
    prompt: "Make the sun burn blue",
    swaps: [
      {
        rule: "#sunDisk",
        from: "#fffaf0 0%, #ffe3a0 42%, #ffad5c 78%, #f0683e 100%",
        to: "#ffffff 0%, #cfe6ff 42%, #6fa8ff 78%, #3d5cf5 100%",
      },
      {
        rule: "#corona",
        from: "#ffd08a70 50%, #ff9a5a28 70%, #ff9a5a00 100%",
        to: "#8ab8ff70 50%, #5a7dff28 70%, #5a7dff00 100%",
      },
      {
        rule: "#halo",
        from: "#ff9a5a3a 0%, #ff7a4a14 40%, #ff7a4a00 100%",
        to: "#5a8cff3a 0%, #4a6cff14 40%, #4a6cff00 100%",
      },
      {
        rule: "#sunLimb",
        from: "#f0683e00 60%, #e2562e90 100%",
        to: "#3d5cf500 60%, #2b3fd890 100%",
      },
    ],
  },
  {
    prompt: "Tilt the orbits the other way",
    swaps: [
      {
        rule: "#system",
        from: "transform: translate(550px, 372px) rotate(-9deg);",
        to: "transform: translate(550px, 372px) rotate(14deg);",
      },
    ],
  },
  {
    prompt: "Double the speed",
    swaps: [
      {
        rule: "#system",
        from: "transform: translate(550px, 372px) rotate(14deg);",
        to: "transform: translate(550px, 372px) rotate(14deg);\n  time-scale: 2;",
      },
    ],
  },
];

/** The hero conversation: each step keeps the changes before it. */
export const SOLAR_STEPS = [
  {
    prompt: "Create a solar system animation from scratch",
    swaps: [] as Swap[],
  },
  ...SOLAR_SWAPS,
].map((step, i) => ({
  ...step,
  edit: applySwaps(SOLAR_SWAPS.slice(0, i).flatMap((s) => s.swaps)),
}));

/** The sun as the scene writes it, and as the exported Lottie does. */
export const SUN_SOURCE = `> #sunDisk {
  type: circle;
  cx: 0;
  cy: 0;
  r: 72px;
  fill: radial-gradient(circle 72px at 0px 0px, #fffaf0 0%, #ffe3a0 42%, #ffad5c 78%, #f0683e 100%);
}`;
export const SUN_LOTTIE = `{"ty":"gr","nm":"sunDisk","it":[{"ty":"gr","nm":"shape","it":[{"ty":"el","d":1,"p":{"a":0,"k":[0,0]},"s":{"a":0,"k":[144,144]}},{"ty":"gf","r":1,"o":{"a":0,"k":100},"t":2,"s":{"a":0,"k":[0,0]},"e":{"a":0,"k":[72,0]},"h":{"a":0,"k":0},"a":{"a":0,"k":0},"g":{"p":4,"k":{"a":0,"k":[0,1,0.98,0.941,0.42,1,0.89,0.627,0.78,1,0.678,0.361,1,0.941,0.408,0.243]}}},{"ty":"tr","p":{"a":0,"k":[0,0]},"a":{"a":0,"k":[0,0]},"s":{"a":0,"k":[100,100]},"r":{"a":0,"k":0},"o":{"a":0,"k":100},"sk":{"a":0,"k":0},"sa":{"a":0,"k":0}}]},{"ty":"tr","p":{"a":0,"k":[0,0]},"a":{"a":0,"k":[0,0]},"s":{"a":0,"k":[100,100]},"r":{"a":0,"k":0},"o":{"a":0,"k":100},"sk":{"a":0,"k":0},"sa":{"a":0,"k":0}}]}`;

export const EYE_KEY = "lottie--magic-eye";
export const EYE_PROMPT =
  "Recolor the background and petals to deep sea blues. Leave the iris alone.";
export const EYE_SWAPS: Swap[] = [
  {
    rule: "background",
    from: "#3900a2 22.48%, #8955e7 60.55%, #ff8000 86.7%, #ffbf00 100%",
    to: "#052a6e 22.48%, #0f6fc9 60.55%, #16b8c9 86.7%, #a8f5e4 100%",
  },
  {
    rule: "petals",
    from: "#ff6be8 53%, #ffc4f5 100%",
    to: "#2fb4f5 53%, #c9f0ff 100%",
  },
];
/** Lines of the imported scene the two swaps touch. */
export const EYE_LINES = 11;
export const editEye = applySwaps(EYE_SWAPS);

/** The prompt recorded in payment-check.css, typed in the Claude app walkthrough. */
export const DEMO_PROMPT =
  "Use Popkorn to make a celebratory checkmark burst for a payment screen";
