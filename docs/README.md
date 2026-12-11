# Popkorn Documentation

Popkorn is a portable format for motion graphics, and a small runtime that plays
it on the web and on mobile. These pages go deeper than the
[project README](../README.md).

The fastest way to get a feel for Popkorn is the
[live playground](https://usepopkorn.dev); these pages fill in the rest.

## Start here

- [Introduction](introduction.md): what Popkorn is, and why it's built on CSS.
- [Getting Started](getting-started.md): try it live, write your first scene,
  put it on a page.
- [Prompting with AI](prompting.md): make and edit scenes with your own agent, and
  why language models already speak the format.

## Coming from another format

- [Coming from Lottie or Rive](coming-from-lottie-and-rive.md): how the
  concepts map, what converts, and how the runtimes compare.
- [Importing Lottie and SVG](importing.md): bring an existing animation or
  drawing into a scene.

## Guides

- [State machines](state-machines.md): named states and transitions for
  toggles, taps, and app-driven behavior.
- [CSS art in Popkorn](css-art-in-popkorn.md): a hack-by-hack translation table
  for single-div CSS art tricks, from `::before`/`::after` layering to
  `box-shadow` copies, into a real scene graph.

## Putting a scene in your project

- [Player API](player-api.md): the web component, the low-level API, and the
  React Native player.

## Reference

- [Format reference](reference.md): every shape, property, and value.
- [Limitations](limitations.md): where the dialect differs from CSS, what
  to use instead, and where platforms and tooling stand today.
- [Architecture](architecture.md): how the pipeline fits together, for
  contributors.

