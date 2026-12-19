/**
 * Herdr layout trees and the two ways setup changes a copy of one: dash docked
 * beside the tab area, or a stack switching between the tab area and dash.
 * Only the node showing the tabs (`content: { tab: "active" }`) is touched.
 */

export type LayoutNode = {
  id?: string;
  type?: string;
  content?: Record<string, unknown>;
  children?: LayoutNode[];
  [key: string]: unknown;
};

export type PanelSide = 'left' | 'right' | 'top';
export const PANEL_SIDES = ['left', 'right', 'top'] as const satisfies readonly PanelSide[];

/** The ids setup gives its nodes, and the layouts it makes. */
export const DASH_NODE = 'dash';
export const DOCK_NODE = 'dash-dock';
export const HOME_STACK = 'dash-home-stack';
export const TABS_FALLBACK_ID = 'dash-tabs';
export const PANEL_LAYOUT = 'dash-panel';
export const HOME_LAYOUT = 'dash-home';

/** The panel's size: wide enough for a 2-column grid beside, tall enough for one row on top. */
const PANEL_SIZE: Record<PanelSide, { px: number; min: number }> = {
  left: { px: 420, min: 280 },
  right: { px: 420, min: 280 },
  top: { px: 300, min: 160 },
};

/** Where a node sits in its parent; the keys that size it there. */
const PLACEMENT_KEYS = ['size', 'min', 'max', 'hidden'] as const;

export class LayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LayoutError';
  }
}

const isTabNode = (node: LayoutNode) =>
  node.type === 'block' && node.content !== undefined && node.content.tab === 'active';

function findTabNode(node: LayoutNode): LayoutNode | undefined {
  if (isTabNode(node)) return node;
  for (const child of node.children ?? []) {
    const found = findTabNode(child);
    if (found) return found;
  }
  return undefined;
}

function ids(node: LayoutNode, into = new Set<string>()): Set<string> {
  if (typeof node.id === 'string') into.add(node.id);
  for (const child of node.children ?? []) ids(child, into);
  return into;
}

/**
 * Replaces the first node showing the tabs with `wrap(it)`, in a copy of the
 * tree. Throws a LayoutError when there is none, or when an id setup adds is
 * already used.
 */
function replaceTabNode(
  tree: LayoutNode,
  newIds: readonly string[],
  wrap: (tabs: LayoutNode) => LayoutNode,
): LayoutNode {
  const taken = ids(tree);
  const clash = newIds.find((id) => taken.has(id));
  if (clash) throw new LayoutError(`the layout already has a node with id "${clash}"`);
  const copy = structuredClone(tree);
  let done = false;
  const visit = (node: LayoutNode): LayoutNode => {
    if (done) return node;
    if (isTabNode(node)) {
      done = true;
      return wrap(node);
    }
    if (node.children) {
      node.children = node.children.map((child) => {
        const replaced = visit(child);
        // A stack showing the tab node keeps showing it, now inside the wrapper.
        if (replaced !== child && node.active === child.id) node.active = replaced.id;
        return replaced;
      });
    }
    return node;
  };
  const result = visit(copy);
  if (!done) {
    throw new LayoutError(
      'the layout has no tab area (a block with content {"tab": "active"}), so setup does not know where dash goes',
    );
  }
  return result;
}

/** Moves the keys that place `node` in its parent onto a new node, leaving it to fill that. */
function takePlacement(node: LayoutNode): { placement: LayoutNode; inner: LayoutNode } {
  const placement: LayoutNode = {};
  const inner: LayoutNode = { ...node };
  for (const key of PLACEMENT_KEYS) {
    if (key in inner) {
      placement[key] = inner[key];
      delete inner[key];
    }
  }
  return { placement, inner };
}

const dashBlock = (terminal: string, extra: LayoutNode = {}): LayoutNode => ({
  id: DASH_NODE,
  type: 'block',
  content: { terminal },
  ...extra,
});

/** The tree with dash docked on `side` of the tab area, at a fixed size. */
export function dockPanel(tree: LayoutNode, side: PanelSide, terminal: string): LayoutNode {
  return replaceTabNode(tree, [DOCK_NODE, DASH_NODE], (tabs) => {
    const { placement, inner } = takePlacement(tabs);
    const { px, min } = PANEL_SIZE[side];
    const dash = dashBlock(terminal, { size: { px }, min });
    return {
      id: DOCK_NODE,
      type: side === 'top' ? 'column' : 'row',
      children: side === 'right' ? [inner, dash] : [dash, inner],
      divider: { width: 1, color: 'border' },
      ...placement,
    };
  });
}

/** The tree with the tab area in a stack whose other child is dash at full size. */
export function homeStack(tree: LayoutNode, terminal: string): { tree: LayoutNode; tabs: string } {
  let tabs = TABS_FALLBACK_ID;
  // The fallback id is only added when the tab node has none, so only then can it clash.
  const tabNode = findTabNode(tree);
  const newIds =
    tabNode && typeof tabNode.id !== 'string'
      ? [HOME_STACK, DASH_NODE, TABS_FALLBACK_ID]
      : [HOME_STACK, DASH_NODE];
  const result = replaceTabNode(tree, newIds, (node) => {
    const { placement, inner } = takePlacement(node);
    if (typeof inner.id === 'string') tabs = inner.id;
    else inner.id = TABS_FALLBACK_ID;
    return {
      id: HOME_STACK,
      type: 'stack',
      active: tabs,
      children: [inner, dashBlock(terminal)],
      ...placement,
    };
  });
  return { tree: result, tabs };
}

/** The terminal a setup layout's dash block shows, if it has one. */
export function dashTerminalIn(tree: LayoutNode): string | undefined {
  if (tree.id === DASH_NODE && typeof tree.content?.terminal === 'string') {
    return tree.content.terminal;
  }
  for (const child of tree.children ?? []) {
    const found = dashTerminalIn(child);
    if (found) return found;
  }
  return undefined;
}
