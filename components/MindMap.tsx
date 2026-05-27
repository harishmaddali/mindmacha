"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/* ---------- types ---------- */

type MMNode = {
  id: string;
  text: string;
  parentId: string | null;
  x: number;
  y: number;
  manual: boolean; // true if user has dragged this node
  width?: number; // user-resized width (px); undefined = auto
  height?: number; // user-resized height (px); undefined = auto
};

type MapState = {
  nodes: Record<string, MMNode>;
  rootId: string;
  order: string[]; // top-level ordering for sibling iteration
};

/* ---------- helpers ---------- */

const STORAGE_KEY = "thought-mindmap:v1";

const uid = () =>
  Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

function buildInitialState(): MapState {
  const rootId = uid();
  const nodes: Record<string, MMNode> = {
    [rootId]: {
      id: rootId,
      text: "",
      parentId: null,
      x: 0,
      y: 0,
      manual: true,
    },
  };
  return { nodes, rootId, order: [rootId] };
}

function childrenOf(state: MapState, id: string): MMNode[] {
  return state.order
    .map((nid) => state.nodes[nid])
    .filter((n) => n && n.parentId === id);
}

/**
 * Auto layout: simple horizontal tree.
 * - Root is fixed at its current x/y.
 * - Each child fans out to the right (or left if depth is negative side... we just go right).
 * - Vertical: stack children spaced by subtree height.
 * - Nodes flagged `manual` keep their position; their subtrees are laid out relative to them.
 */
function layout(state: MapState): MapState {
  const ROW = 70; // vertical spacing per leaf
  const COL = 260; // horizontal spacing per depth level

  const nodes = { ...state.nodes };

  // Compute leaf count per node (size of subtree in terms of leaves)
  const leafCount: Record<string, number> = {};
  const compute = (id: string): number => {
    const kids = state.order
      .map((nid) => nodes[nid])
      .filter((n) => n && n.parentId === id);
    if (kids.length === 0) {
      leafCount[id] = 1;
      return 1;
    }
    let total = 0;
    for (const k of kids) total += compute(k.id);
    leafCount[id] = total;
    return total;
  };
  compute(state.rootId);

  // Recurse and place, skipping manual nodes' own position but still laying out their kids relative
  const place = (id: string, anchorX: number, anchorY: number) => {
    const node = nodes[id];
    if (!node) return;
    if (!node.manual) {
      nodes[id] = { ...node, x: anchorX, y: anchorY };
    }
    const me = nodes[id];
    const kids = state.order
      .map((nid) => nodes[nid])
      .filter((n) => n && n.parentId === id);
    if (kids.length === 0) return;

    const totalLeaves = kids.reduce((s, k) => s + (leafCount[k.id] || 1), 0);
    const totalHeight = totalLeaves * ROW;
    let cursor = me.y - totalHeight / 2;
    for (const k of kids) {
      const kLeaves = leafCount[k.id] || 1;
      const kHeight = kLeaves * ROW;
      const kY = cursor + kHeight / 2;
      cursor += kHeight;
      place(k.id, me.x + COL, kY);
    }
  };

  place(state.rootId, nodes[state.rootId].x, nodes[state.rootId].y);
  return { ...state, nodes };
}

function loadState(): MapState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MapState;
    if (!parsed || !parsed.nodes || !parsed.rootId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveState(state: MapState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

/* ---------- component ---------- */

export default function MindMap() {
  const [state, setState] = useState<MapState>(() => buildInitialState());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  // Viewport (pan + zoom)
  const [viewport, setViewport] = useState({ x: 0, y: 0, scale: 1 });
  const [panning, setPanning] = useState(false);
  const panStart = useRef<{ x: number; y: number; vx: number; vy: number } | null>(
    null,
  );

  // Dragging a node
  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    nodeStartX: number;
    nodeStartY: number;
    moved: boolean;
  } | null>(null);

  // Resizing a node
  const resizeRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null>(null);

  const rootElRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const nodeElRefs = useRef<Record<string, HTMLDivElement | null>>({});

  /* ---- hydration & initial centering ---- */
  useEffect(() => {
    const loaded = loadState();
    const initial = loaded ?? buildInitialState();
    const laid = layout(initial);
    setState(laid);

    // Center viewport on root
    const w = typeof window !== "undefined" ? window.innerWidth : 1280;
    const h = typeof window !== "undefined" ? window.innerHeight : 720;
    const root = laid.nodes[laid.rootId];
    setViewport({ x: w / 2 - root.x, y: h / 2 - root.y, scale: 1 });
    setSelectedId(laid.rootId);
    // Auto-edit the root node if it's empty
    if (!root.text) setEditingId(laid.rootId);
    setHydrated(true);
  }, []);

  /* ---- persist on change ---- */
  useEffect(() => {
    if (!hydrated) return;
    saveState(state);
  }, [state, hydrated]);

  /* ---- focus input when editing ---- */
  useLayoutEffect(() => {
    if (editingId && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
      autosize(inputRef.current);
    }
  }, [editingId]);

  /* ---- helpers using state setter ---- */

  const updateState = useCallback(
    (mutator: (s: MapState) => MapState, doLayout = true) => {
      setState((prev) => {
        const next = mutator(prev);
        return doLayout ? layout(next) : next;
      });
    },
    [],
  );

  const addNode = useCallback(
    (parentId: string, focusAfter = true): string => {
      const newId = uid();
      updateState((s) => {
        const node: MMNode = {
          id: newId,
          text: "",
          parentId,
          x: 0,
          y: 0,
          manual: false,
        };
        return {
          ...s,
          nodes: { ...s.nodes, [newId]: node },
          order: [...s.order, newId],
        };
      });
      if (focusAfter) {
        setSelectedId(newId);
        setEditingId(newId);
      }
      return newId;
    },
    [updateState],
  );

  const addSibling = useCallback(
    (id: string): string | null => {
      const node = state.nodes[id];
      if (!node || !node.parentId) {
        // root: create a child instead
        return addNode(id);
      }
      return addNode(node.parentId);
    },
    [state.nodes, addNode],
  );

  const deleteNode = useCallback(
    (id: string) => {
      if (id === state.rootId) return; // never delete root
      const toDelete = new Set<string>();
      const recurse = (nid: string) => {
        toDelete.add(nid);
        for (const child of state.order) {
          const c = state.nodes[child];
          if (c && c.parentId === nid) recurse(c.id);
        }
      };
      recurse(id);

      const parentId = state.nodes[id]?.parentId ?? state.rootId;

      updateState((s) => {
        const nodes = { ...s.nodes };
        for (const d of toDelete) delete nodes[d];
        const order = s.order.filter((nid) => !toDelete.has(nid));
        return { ...s, nodes, order };
      });
      setSelectedId(parentId);
      setEditingId(null);
    },
    [state.rootId, state.nodes, state.order, updateState],
  );

  const updateText = useCallback(
    (id: string, text: string) => {
      updateState(
        (s) => ({
          ...s,
          nodes: { ...s.nodes, [id]: { ...s.nodes[id], text } },
        }),
        false, // no layout needed for text edits
      );
    },
    [updateState],
  );

  const resetAll = useCallback(() => {
    if (
      !confirm(
        "Clear the whole map? This wipes all nodes and starts fresh.",
      )
    )
      return;
    const fresh = layout(buildInitialState());
    setState(fresh);
    setSelectedId(fresh.rootId);
    setEditingId(fresh.rootId);
    const w = window.innerWidth;
    const h = window.innerHeight;
    setViewport({ x: w / 2, y: h / 2, scale: 1 });
  }, []);

  const recenter = useCallback(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ids = state.order.filter((id) => state.nodes[id]);
    if (ids.length === 0) return;

    // Bounding box of all node centers, padded for node footprint
    const NODE_PAD_X = 160; // approx half max node width
    const NODE_PAD_Y = 40; // approx half node height
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const id of ids) {
      const n = state.nodes[id];
      if (n.x - NODE_PAD_X < minX) minX = n.x - NODE_PAD_X;
      if (n.y - NODE_PAD_Y < minY) minY = n.y - NODE_PAD_Y;
      if (n.x + NODE_PAD_X > maxX) maxX = n.x + NODE_PAD_X;
      if (n.y + NODE_PAD_Y > maxY) maxY = n.y + NODE_PAD_Y;
    }

    const mapW = Math.max(maxX - minX, 1);
    const mapH = Math.max(maxY - minY, 1);

    // Leave ~80px margin around for HUD/toolbar/help breathing room
    const MARGIN = 80;
    const availW = Math.max(w - MARGIN * 2, 100);
    const availH = Math.max(h - MARGIN * 2, 100);

    const scale = clamp(Math.min(availW / mapW, availH / mapH, 1), 0.25, 1);

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    setViewport({
      x: w / 2 - cx * scale,
      y: h / 2 - cy * scale,
      scale,
    });
  }, [state.nodes, state.order]);

  const autoArrange = useCallback(() => {
    updateState((s) => {
      const nodes = { ...s.nodes };
      for (const id of Object.keys(nodes)) {
        if (id === s.rootId) continue;
        nodes[id] = { ...nodes[id], manual: false };
      }
      return { ...s, nodes };
    });
  }, [updateState]);

  /* ---- pan handlers ---- */

  const onCanvasMouseDown = (e: React.MouseEvent) => {
    // Only background, not a node or floating UI
    const t = e.target as HTMLElement;
    if (t.closest(".mm-node")) return;
    if (t.closest(".mm-help") || t.closest(".mm-help-toggle")) return;
    panStart.current = {
      x: e.clientX,
      y: e.clientY,
      vx: viewport.x,
      vy: viewport.y,
    };
    setPanning(true);
    // deselect if clicking empty space
    setSelectedId(null);
    setEditingId(null);
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      // resize takes priority
      if (resizeRef.current) {
        const rr = resizeRef.current;
        const dw = (e.clientX - rr.startX) / viewport.scale;
        const dh = (e.clientY - rr.startY) / viewport.scale;
        const newW = clamp(rr.startW + dw, 80, 800);
        const newH = clamp(rr.startH + dh, 32, 600);
        setState((prev) => ({
          ...prev,
          nodes: {
            ...prev.nodes,
            [rr.id]: {
              ...prev.nodes[rr.id],
              width: newW,
              height: newH,
            },
          },
        }));
        return;
      }
      // node drag
      if (dragRef.current) {
        const dr = dragRef.current;
        const dx = (e.clientX - dr.startX) / viewport.scale;
        const dy = (e.clientY - dr.startY) / viewport.scale;
        if (Math.abs(dx) + Math.abs(dy) > 3) dr.moved = true;
        setState((prev) => ({
          ...prev,
          nodes: {
            ...prev.nodes,
            [dr.id]: {
              ...prev.nodes[dr.id],
              x: dr.nodeStartX + dx,
              y: dr.nodeStartY + dy,
              manual: true,
            },
          },
        }));
        return;
      }
      // pan
      if (panStart.current && panning) {
        const dx = e.clientX - panStart.current.x;
        const dy = e.clientY - panStart.current.y;
        setViewport((v) => ({
          ...v,
          x: panStart.current!.vx + dx,
          y: panStart.current!.vy + dy,
        }));
      }
    };
    const onUp = () => {
      if (dragRef.current) {
        // After drag, re-layout descendants relative to new position
        setState((prev) => layout(prev));
      }
      if (resizeRef.current) {
        // Re-layout so siblings/children adjust to the new bounding size
        setState((prev) => layout(prev));
      }
      dragRef.current = null;
      resizeRef.current = null;
      panStart.current = null;
      setPanning(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [viewport.scale, panning]);

  /* ---- zoom ---- */
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 30) {
      // treat as pan via two-finger trackpad
      setViewport((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      return;
    }
    // Zoom toward cursor
    e.preventDefault?.();
    const delta = -e.deltaY * 0.0015;
    setViewport((v) => {
      const newScale = clamp(v.scale * (1 + delta), 0.25, 2.5);
      const ratio = newScale / v.scale;
      const px = e.clientX;
      const py = e.clientY;
      return {
        scale: newScale,
        x: px - (px - v.x) * ratio,
        y: py - (py - v.y) * ratio,
      };
    });
  };

  /* ---- help panel: close on Esc / outside click ---- */
  useEffect(() => {
    if (!helpOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setHelpOpen(false);
      }
    };
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".mm-help") || target.closest(".mm-help-toggle")) return;
      setHelpOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDocMouseDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDocMouseDown);
    };
  }, [helpOpen]);

  /* ---- keyboard ---- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // If user is editing inside the textarea, the textarea's own handler
      // intercepts Enter / Tab. We still let Escape, etc. through here for
      // navigation cases when no input is focused.
      if (editingId) return;
      if (!selectedId) return;

      // ignore if focus is on an input element other than ours
      const ae = document.activeElement;
      if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;

      if (e.key === "Enter") {
        e.preventDefault();
        const next = addSibling(selectedId);
        if (next) {
          setSelectedId(next);
          setEditingId(next);
        }
      } else if (e.key === "Tab") {
        e.preventDefault();
        const next = addNode(selectedId);
        if (next) {
          setSelectedId(next);
          setEditingId(next);
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedId !== state.rootId) {
          e.preventDefault();
          deleteNode(selectedId);
        }
      } else if (e.key === "F2" || e.key === " ") {
        e.preventDefault();
        setEditingId(selectedId);
      } else if (e.key === "Escape") {
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingId, selectedId, addSibling, addNode, deleteNode, state.rootId]);

  /* ---- node interactions ---- */

  const onNodeMouseDown = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (editingId === id) return;
    const node = state.nodes[id];
    if (!node) return;
    dragRef.current = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      nodeStartX: node.x,
      nodeStartY: node.y,
      moved: false,
    };
    setSelectedId(id);
  };

  const onNodeClick = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    // if it was a drag (moved), don't enter edit; otherwise just select.
    if (dragRef.current && dragRef.current.moved) return;
    setSelectedId(id);
  };

  const onNodeDoubleClick = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setSelectedId(id);
    setEditingId(id);
  };

  const onResizeHandleMouseDown = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    e.preventDefault();
    const node = state.nodes[id];
    if (!node) return;
    const el = nodeElRefs.current[id];
    // Fall back to current rendered size if no explicit width/height yet
    const startW = node.width ?? (el ? el.offsetWidth : 160);
    const startH = node.height ?? (el ? el.offsetHeight : 40);
    resizeRef.current = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      startW,
      startH,
    };
    setSelectedId(id);
  };

  /* ---- edges (SVG paths) ---- */
  const edges = useMemo(() => {
    const list: { id: string; d: string }[] = [];
    for (const id of state.order) {
      const n = state.nodes[id];
      if (!n || !n.parentId) continue;
      const p = state.nodes[n.parentId];
      if (!p) continue;
      // Cubic bezier from parent to child, offset by 10000 because svg origin is at -10000,-10000
      const x1 = p.x + 10000;
      const y1 = p.y + 10000;
      const x2 = n.x + 10000;
      const y2 = n.y + 10000;
      const mx = (x1 + x2) / 2;
      const d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      list.push({ id: id, d });
    }
    return list;
  }, [state.nodes, state.order]);

  /* ---- render ---- */
  const transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;

  return (
    <div
      ref={rootElRef}
      className={`mm-root ${panning ? "panning" : ""}`}
      onMouseDown={onCanvasMouseDown}
      onWheel={onWheel}
    >
      {/* HUD */}
      <div className="mm-hud">
        <div className="mm-hud-title">
          <span className="dot" />
          <span>Thought Map</span>
        </div>
      </div>

      <div className="mm-toolbar">
        <button className="mm-btn" onClick={autoArrange} title="Auto-arrange">
          ↻ Arrange
        </button>
        <button className="mm-btn" onClick={recenter} title="Recenter">
          ⌖ Center
        </button>
        <button
          className="mm-btn danger"
          onClick={resetAll}
          title="Clear map"
        >
          ✕ Clear
        </button>
      </div>

      {helpOpen && (
        <div className="mm-help" role="dialog" aria-label="Keyboard shortcuts and help">
          <h4>Type freely. Map your thoughts.</h4>
          <div>
            <kbd>Enter</kbd> sibling · <kbd>Tab</kbd> child ·{" "}
            <kbd>Dbl-click</kbd> edit
          </div>
          <div>
            <kbd>Del</kbd> remove · drag node to move · drag corner to resize
          </div>
          <div>drag canvas to pan</div>
          <div>
            <kbd>⌘</kbd>+scroll to zoom · auto-saved locally
          </div>
        </div>
      )}

      <button
        type="button"
        className={`mm-help-toggle ${helpOpen ? "open" : ""}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setHelpOpen((v) => !v);
        }}
        aria-label={helpOpen ? "Close help" : "Open help"}
        aria-expanded={helpOpen}
        title="Help"
      >
        ?
      </button>

      {/* Viewport */}
      <div className="mm-viewport" style={{ transform }}>
        <svg
          className="mm-svg"
          viewBox="0 0 20000 20000"
          preserveAspectRatio="xMinYMin meet"
        >
          {edges.map((e) => (
            <path key={e.id} className="mm-edge" d={e.d} />
          ))}
        </svg>

        {state.order.map((id) => {
          const n = state.nodes[id];
          if (!n) return null;
          const isRoot = id === state.rootId;
          const isSel = selectedId === id;
          const isEdit = editingId === id;
          const sizeStyle: React.CSSProperties = {};
          if (n.width != null) {
            sizeStyle.width = n.width;
            sizeStyle.minWidth = n.width;
            sizeStyle.maxWidth = "none";
          }
          if (n.height != null) {
            sizeStyle.height = n.height;
            sizeStyle.minHeight = n.height;
          }
          return (
            <div
              key={id}
              ref={(el) => {
                nodeElRefs.current[id] = el;
              }}
              className={[
                "mm-node",
                isRoot ? "root" : "",
                isSel ? "selected" : "",
                isEdit ? "editing" : "",
                dragRef.current?.id === id ? "dragging" : "",
                resizeRef.current?.id === id ? "resizing" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ left: n.x, top: n.y, ...sizeStyle }}
              onMouseDown={(e) => onNodeMouseDown(e, id)}
              onClick={(e) => onNodeClick(e, id)}
              onDoubleClick={(e) => onNodeDoubleClick(e, id)}
            >
              {isEdit ? (
                <textarea
                  ref={inputRef}
                  className="mm-node-input"
                  value={n.text}
                  rows={1}
                  onChange={(e) => {
                    updateText(id, e.target.value);
                    autosize(e.currentTarget);
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      setEditingId(null);
                      const next = addSibling(id);
                      if (next) {
                        setSelectedId(next);
                        setEditingId(next);
                      }
                    } else if (e.key === "Tab") {
                      e.preventDefault();
                      setEditingId(null);
                      const next = addNode(id);
                      if (next) {
                        setSelectedId(next);
                        setEditingId(next);
                      }
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  onBlur={() => setEditingId(null)}
                  placeholder={isRoot ? "What's on your mind?" : "idea…"}
                />
              ) : n.text ? (
                <span>{n.text}</span>
              ) : (
                <span className="mm-placeholder">
                  {isRoot ? "What's on your mind?" : "idea…"}
                </span>
              )}
              {isSel && !isEdit && (
                <div
                  className="mm-resize-handle"
                  onMouseDown={(e) => onResizeHandleMouseDown(e, id)}
                  title="Drag to resize"
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="mm-zoom">
        <button
          className="mm-btn"
          onClick={() =>
            setViewport((v) => ({ ...v, scale: clamp(v.scale - 0.1, 0.25, 2.5) }))
          }
        >
          −
        </button>
        <div className="mm-zoom-display">
          {Math.round(viewport.scale * 100)}%
        </div>
        <button
          className="mm-btn"
          onClick={() =>
            setViewport((v) => ({ ...v, scale: clamp(v.scale + 0.1, 0.25, 2.5) }))
          }
        >
          +
        </button>
      </div>
    </div>
  );
}

/* ---------- utils ---------- */

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function autosize(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
}
