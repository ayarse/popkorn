export type Made = {
  id: string;
  title: string;
  /** The prompt recorded in the scene's own header. */
  prompt?: string;
  model?: string;
  aspect: number;
  load: () => Promise<string>;
};

// Copies of community scenes, so the page never depends on a database row.
export const MADE_LARGE: Made[] = [
  {
    id: "6i0731214q632062",
    title: "Vinyl player",
    prompt:
      "Generate a richly animated premium isometric vinyl record player in burgundy, charcoal, and warm cream. Choreograph a complete playback sequence: an illustrated sleeve slides into view, the record emerges with a slight wobble, lifts above the platter, and settles onto the spindle. The platter accelerates gradually, reflections sweep across the grooves, and the tonearm lifts, swings into position, and gently lowers. While playing, animate bouncing level meters, a softly pulsing power light, vibrating speaker cones, and rhythmic sound-wave arcs. Clicking the record pauses playback with believable deceleration; clicking again resumes it. At the end, the tonearm returns, the record lifts back into its sleeve, and the sequence loops seamlessly. Use crisp vector shapes, convincing isometric depth, subtle shadows, and carefully staggered motion.",
    model: "Claude Opus 5.5",
    aspect: 960 / 640,
    load: () =>
      import("@/assets/gallery/vinyl-player.css?raw").then((m) => m.default),
  },
  {
    id: "3n4t0n6s67735y1o",
    title: "Microscope",
    prompt:
      "Generate a richly animated microscope beside a large circular view of its slide, using ivory, graphite, muted teal, and coral. Animate the slide clicking into place, the objective turret rotating, and the focus knob bringing an initially soft specimen into crisp vector detail. Inside the view, microorganisms swim using visibly coordinated flagella or cilia, particles drift in fluid currents, and a translucent cell slowly divides. Dragging the slide moves the viewed region consistently in the opposite direction. Switching magnification changes both scale and visible detail. Keep the microscope's mechanical motion connected to the changing specimen view.",
    model: "Claude Opus 5.5",
    aspect: 1200 / 760,
    load: () =>
      import("@/assets/gallery/microscope.css?raw").then((m) => m.default),
  },
];
export const MADE_SMALL: Made[] = [
  {
    id: "6m6s0j0a5t3i0o68",
    title: "Dancing in the rain",
    model: "Claude Opus 5.5, one shot",
    aspect: 1,
    load: () =>
      import("@/assets/gallery/rain-dance.css?raw").then((m) => m.default),
  },
  {
    id: "282w0l44396s592h",
    title: "Dancing in the snow",
    aspect: 1,
    load: () =>
      import("@/assets/gallery/snow-dance.css?raw").then((m) => m.default),
  },
  {
    id: "3n5q0t4z732f2t1j",
    title: "Rainy day bike ride",
    model: "Gemini",
    aspect: 800 / 500,
    load: () =>
      import("@/assets/gallery/rainy-ride.css?raw").then((m) => m.default),
  },
  {
    id: "5d5m3m1p2q4a5s5s",
    title: "Astronaut",
    aspect: 1200 / 700,
    load: () =>
      import("@/assets/gallery/astronaut.css?raw").then((m) => m.default),
  },
];
