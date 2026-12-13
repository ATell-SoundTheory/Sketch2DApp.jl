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

## Using the editor

The layout follows Fusion 360 and FreeCAD's sketcher: tools in a ribbon at the top, a
browser with the geometry, dimensions and constraints on the left, and a sketch palette
with the status, display options and selection on the right. Both side panels can be
hidden.

- **Create**: lines (nearly level or upright lines snap and get a horizontal or vertical
  constraint), circles, arcs, points, guide lines, tangent lines and tangent circles
- **Modify**: trim, extend, fillet, chamfer, offset, mirror, patterns and construction
  geometry. Offsets and patterns stay linked and follow the original.
- **Constrain**: coincident, horizontal/vertical, parallel, perpendicular, tangent, equal,
  concentric, collinear, midpoint, symmetric and fix
- **Dimension**: tap a line for its length, a circle for its radius, two points for a
  distance or two lines for an angle. Tap a dimension to change it, or drag it to move it
  (its position is saved with the sketch).
- **Parameters**: name the sizes you reuse (say `width = 90` and `wall = width / 15`) in
  the Parameters section, then type expressions like `width - 2 * wall` or `d12 / 2` into
  any dimension. Every dimension has a name you can change in the palette. Units are
  checked: `width + 3 mm` works, `width + 30°` doesn't. Typing `name = value` in any value
  box names it: a dimension gets that name, other values create a parameter. Offsets,
  patterns, fillets and chamfers take expressions too, e.g. a pattern with `holes` copies;
  select one to change its values later. Names are suggested as you type (Tab picks one).
  Save the parameter values as named sets, like Small and Large, and switch between them.
  Switch on *Measure only* to have a dimension show a size instead of setting it.
- **Construction geometry**: switch on *Construction* in the prompt while drawing (or press
  `X`) to draw dashed helper lines, circles and arcs that don't count as the outline. Turn
  existing geometry into construction geometry, or back, in the palette.
- **View**: the buttons next to the zoom controls show or hide dimensions and constraint
  icons.

Tools work either way round: select geometry and then pick a tool, or pick a tool and
follow the prompt above the drawing. Values are typed into a small box next to where you
tapped. Blue geometry can still move, black geometry is fully defined, and red shows
conflicts. The geometric algebra section of the palette shows the selected item as PGA,
CGA and Lie sphere multivectors.

**Navigation** works with touch, trackpad and mouse: drag empty space to pan, pinch to
zoom, scroll with two fingers on a trackpad to pan, and use the mouse wheel or ctrl+scroll
to zoom. Drag points to move them.

**Shortcuts**: `S` select, `L` line, `C` circle, `A` arc, `P` point, `G` guide line,
`T` trim, `E` extend, `D` dimension, `O` offset, `M` mirror, `X` construction (while
drawing: construction mode), `V` show or hide dimensions, `B` constraint icons, `F` fit,
`Enter` done, `Esc` cancel, `Del` delete, `Ctrl+Z` / `Ctrl+Shift+Z` undo and redo.

## Development

The built front end is committed in `frontend/dist`, so using the package needs no
Node.js. To work on the front end (TypeScript and Vite):

```sh
cd frontend
npm install
npm run dev      # http://localhost:5173 with hot reload
npm run build    # updates frontend/dist
npx playwright install chromium   # once
npm run test:e2e # end-to-end tests; start their own server on port 8766
```

with the Julia server started as

```julia
serve(; port = 8765, launch = false, dev_origins = ["http://localhost:5173"])
```

Constructions.jl is listed as a direct dependency only so that its unregistered source
can be given in `[sources]`; this can be removed once it is registered.
