# Sketch2DApp.jl

[![Runtests](https://github.com/ATell-SoundTheory/Sketch2DApp.jl/actions/workflows/Runtests.yml/badge.svg?branch=main)](https://github.com/ATell-SoundTheory/Sketch2DApp.jl/actions/workflows/Runtests.yml?query=branch%3Amain)

A local web editor for [Sketch2D.jl](https://github.com/ATell-SoundTheory/Sketch2D.jl),
the parametric 2D sketcher built on geometric algebra. The sketch lives in Julia; the
browser draws it and sends editing commands over a WebSocket.

```julia
using Sketch2DApp
app = serve()                 # opens http://127.0.0.1:8765/ in the browser
app.editor.sketch             # the sketch being edited, live from the REPL
close(app)
```

`serve(sketch)` edits an existing `Sketch`. All tabs share the same sketch and stay in
sync. The server only listens on `127.0.0.1` and only accepts WebSocket connections from
its own pages.

## Features

- Drawing tools: points, segments (chained), construction lines, circles, arcs, trim and
  extend
- Constraints from the selection: coincident, on curve, midpoint, horizontal, vertical,
  parallel, perpendicular, collinear, tangent, equal, concentric, symmetric, fix, and
  distance, radius and angle dimensions (double-click a dimension to edit it)
- Editing operations: fillet, chamfer, mirror, tangent lines and tangent circles
- Live features: offsets, mirrors, fillets, linear and circular patterns
- Dragging with the constraint solver, undo/redo, and constraint status coloring
  (blue: under-constrained, black: fully constrained, red: conflicting)
- A geometric algebra inspector that shows the PGA2D, CGA2D and LSG2D multivectors of
  the selected entity, or the residual of a selected constraint
- Examples, and JSON, SVG and DXF export

Shortcuts: `S` select, `P` point, `L` segment, `I` line, `C` circle, `A` arc, `T` trim,
`E` extend, `F` fit, `Esc` cancel, `Del` delete, `Ctrl+Z`/`Ctrl+Shift+Z` undo/redo,
`Ctrl+A` select all. Pan with the right or middle mouse button (or space + drag), zoom
with the wheel.

## Development

The built front end is committed in `frontend/dist`, so using the package needs no
Node.js. To work on the front end (TypeScript and Vite):

```sh
cd frontend
npm install
npm run dev      # http://localhost:5173 with hot reload
npm run build    # updates frontend/dist
```

with the Julia server started as

```julia
serve(; port = 8765, launch = false, dev_origins = ["http://localhost:5173"])
```

Constructions.jl is listed as a direct dependency only so that its unregistered source
can be given in `[sources]`; this can be removed once it is registered.
