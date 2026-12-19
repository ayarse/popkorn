// Node keys ("@", "@0", "@0.2": child-index paths) over the built scene tree.

/** The slice of a player `SceneNode` the editor reads. */
export interface TreeNode {
  id: string;
  className?: string;
  children: TreeNode[];
  shapeData?: { type: string };
}

/** What is selected: the rule to edit, and the one node to box. */
export interface Selection {
  selector: string;
  id: string;
  key: string | null;
  /** The inspector field to focus once, for a just-created element. */
  focus?: "content";
  /** Editing the `@define` this instance uses; the canvas keeps showing the instance. */
  symbol?: string;
}

/** The source selector that draws a node: `.class`, `#id` or `root`. */
export function ruleSelector(node: TreeNode): string {
  if (node.className) return `.${node.className}`;
  return node.id === "root" ? "root" : `#${node.id}`;
}

export function nodeAtKey(root: TreeNode, key: string): TreeNode | null {
  if (!key.startsWith("@")) return null;
  let n: TreeNode | undefined = root;
  if (key.length > 1)
    for (const part of key.slice(1).split(".")) {
      if (!/^\d+$/.test(part)) return null;
      n = n.children[Number(part)];
      if (!n) return null;
    }
  return n;
}

/** Root first, the key itself last: "@0.2" → ["@", "@0", "@0.2"]. */
export function ancestorKeys(key: string): string[] {
  if (key === "@") return ["@"];
  const parts = key.slice(1).split(".");
  return ["@", ...parts.map((_, i) => `@${parts.slice(0, i + 1).join(".")}`)];
}

const childKey = (key: string, i: number) =>
  key === "@" ? `@${i}` : `${key}.${i}`;

/** Key of the first node in document order that matches. */
export function findKey(
  root: TreeNode,
  match: (n: TreeNode) => boolean,
  key = "@",
): string | null {
  if (match(root)) return key;
  for (let i = 0; i < root.children.length; i++) {
    const k = findKey(root.children[i], match, childKey(key, i));
    if (k) return k;
  }
  return null;
}

/** How many nodes one rule draws (a class, a repeat, a symbol instance). */
export function countBySelector(root: TreeNode, selector: string): number {
  let n = ruleSelector(root) === selector ? 1 : 0;
  for (const c of root.children) n += countBySelector(c, selector);
  return n;
}

/** How many nodes in the tree match. */
export function countNodes(
  root: TreeNode,
  match: (n: TreeNode) => boolean,
): number {
  let n = match(root) ? 1 : 0;
  for (const c of root.children) n += countNodes(c, match);
  return n;
}

export function selectionAt(root: TreeNode, key: string): Selection | null {
  const node = nodeAtKey(root, key);
  return node ? { selector: ruleSelector(node), id: node.id, key } : null;
}

/** First node drawn by `selector` (a `:state()` suffix is ignored for the lookup). */
export function selectionFor(
  root: TreeNode,
  selector: string,
): Selection | null {
  const base = selector.replace(/:state\(.*$/, "");
  const key = findKey(root, (n) => ruleSelector(n) === base);
  return key ? { ...(selectionAt(root, key) as Selection), selector } : null;
}

/** After a rebuild: keep the key if it still holds the same id, else the id's first match, else nothing. */
export function reconcileSelection(
  root: TreeNode,
  sel: Selection,
): Selection | null {
  if (sel.key) {
    const node = nodeAtKey(root, sel.key);
    if (node && node.id === sel.id) return sel;
  }
  const key = findKey(root, (n) => n.id === sel.id);
  return key ? { ...sel, key } : null;
}
