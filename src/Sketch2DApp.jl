"""
    Sketch2DApp

A local web editor for [Sketch2D.jl](https://github.com/ATell-SoundTheory/Sketch2D.jl)
sketches. [`serve`](@ref) starts a server on `127.0.0.1` and opens the editor in the
browser; the sketch lives in Julia and is edited through `Sketch2D.Editor` commands sent
over a WebSocket.
"""
module Sketch2DApp

using HTTP
using HTTP.WebSockets
using HTTP.WebSockets: WebSocket, WebSocketError
import JSON
using Sketch2D
using Sketch2D: Id, PointId, SegmentId, LineId, CircleId, ArcId, ConstraintId, FeatureId
import CliffordGeometry
using PrecompileTools: @setup_workload, @compile_workload

export serve

include("inspect.jl")
include("examples.jl")

const DIST = normpath(joinpath(@__DIR__, "..", "frontend", "dist"))

const MIME_TYPES = Dict(".html" => "text/html; charset=utf-8", ".js" => "text/javascript; charset=utf-8",
                        ".css" => "text/css; charset=utf-8", ".svg" => "image/svg+xml", ".json" => "application/json",
                        ".ico" => "image/x-icon", ".png" => "image/png", ".woff2" => "font/woff2", ".map" => "application/json")

"""
    App

A running editor server, returned by [`serve`](@ref). `app.editor` is the shared
`Sketch2D.Editor` (and `app.editor.sketch` the sketch); `close(app)` stops the server.
"""
mutable struct App
    server::Any
    port::Int
    editor::Editor
    lock::ReentrantLock
    clients::Set{WebSocket}
    origins::Vector{String}
end

url(app::App) = "http://127.0.0.1:$(app.port)/"
Base.show(io::IO, app::App) = print(io, "Sketch2DApp(", url(app), isopen(app) ? "" : ", closed", ")")
Base.isopen(app::App) = isopen(app.server)
Base.close(app::App) = (foreach(ws -> try close(ws) catch end, collect(app.clients)); close(app.server); nothing)
Base.wait(app::App) = wait(app.server)

"""
    serve(sketch = Sketch(); port = 8765, launch = true, dev_origins = String[]) -> App

Start the editor for `sketch` on `http://127.0.0.1:port` and open it in the default
browser (unless `launch = false`). The sketch is shared by all browser tabs and stays
accessible from Julia as `app.editor.sketch`. Use `port = 0` for any free port.

Only pages served by this server may connect to its WebSocket (and pages from
`dev_origins`, e.g. `"http://localhost:5173"` for the Vite development server).
"""
function serve(sketch::Sketch = Sketch(); port::Integer = 8765, launch::Bool = true, dev_origins = String[])
    isfile(joinpath(DIST, "index.html")) || error("the front end is not built; run `npm run build` in $(dirname(DIST))")
    app = App(nothing, 0, Editor(sketch), ReentrantLock(), Set{WebSocket}(), String[])
    server = HTTP.listen!(handler(app), "127.0.0.1", port)
    app.server = server
    app.port = Int(HTTP.port(server))
    app.origins = ["http://127.0.0.1:$(app.port)", "http://localhost:$(app.port)", dev_origins...]
    @info "Sketch2D editor running at $(url(app))"
    launch && _open_browser(url(app))
    app
end

function _open_browser(u)
    cmd = Sys.isapple() ? `open $u` : Sys.iswindows() ? `cmd /c start $u` : `xdg-open $u`
    try
        run(pipeline(cmd; stdout = devnull, stderr = devnull); wait = false)
    catch err
        @warn "could not open a browser; visit $u" exception = err
    end
end

handler(app::App) = function (http::HTTP.Stream)
    req = http.message
    path = HTTP.URI(req.target).path
    if path == "/ws" && WebSockets.isupgrade(req)
        origin = HTTP.header(req, "Origin", "")
        if !(origin in app.origins)
            HTTP.setstatus(http, 403)
            HTTP.startwrite(http)
            write(http, "forbidden origin")
            return
        end
        WebSockets.upgrade(ws -> _session(app, ws), http)
    else
        _static(http, path)
    end
end

function _static(http::HTTP.Stream, path::AbstractString)
    rel = path == "/" ? "index.html" : lstrip(HTTP.unescapeuri(path), '/')
    file = normpath(joinpath(DIST, rel))
    if !startswith(file, DIST) || !isfile(file)
        HTTP.setstatus(http, 404)
        HTTP.startwrite(http)
        write(http, "not found")
        return
    end
    HTTP.setstatus(http, 200)
    HTTP.setheader(http, "Content-Type" => get(MIME_TYPES, lowercase(splitext(file)[2]), "application/octet-stream"))
    HTTP.setheader(http, "Cache-Control" => "no-cache")
    HTTP.startwrite(http)
    write(http, read(file))
    nothing
end

# --- the WebSocket protocol ---------------------------------------------------------------
# Client → server: {"rid": n, "op": ..., args...} (the request id is "rid" because
# commands use "id" for entities)
# Server → client: {"reply": n, ...answer} for every request, and {"broadcast": true,
# "changes": ..., ...} to the other clients after every change, so all tabs stay in sync.

const _QUERIES = Set(["state", "hit", "export", "inspect", "examples"])

function _session(app::App, ws::WebSocket)
    lock(app.lock) do
        push!(app.clients, ws)
    end
    try
        for msg in ws
            req = try
                JSON.parse(String(msg); dicttype = Dict{String,Any})
            catch
                continue
            end
            req isa AbstractDict || continue
            # answer and broadcast under the lock, so that every client receives the
            # change sets in the order in which they were produced
            lock(app.lock) do
                answer, broadcast = handle(app, req)
                answer["reply"] = get(req, "rid", nothing)
                WebSockets.send(ws, JSON.json(answer))
                broadcast === nothing || _broadcast(app, ws, broadcast)
            end
        end
    catch err
        err isa WebSocketError || err isa EOFError || err isa Base.IOError || @warn "WebSocket session ended" exception = err
    finally
        lock(app.lock) do
            delete!(app.clients, ws)
        end
    end
end

function _broadcast(app::App, from, msg)
    str = JSON.json(msg)
    for ws in collect(app.clients)
        ws === from && continue
        try
            WebSockets.send(ws, str)
        catch
        end
    end
end

"""
    handle(app, request::AbstractDict) -> (answer, broadcast)

Run one request: the commands of `Sketch2D.execute!` plus `inspect` (geometric algebra
details of an entity or constraint), `examples` (the list of examples) and `example`
(load one by `name`). `broadcast` is the message for the other clients, or `nothing`.
"""
function handle(app::App, req::AbstractDict)
    op = string(get(req, "op", ""))
    ed = app.editor
    answer = try
        if op == "state"
            Dict{String,Any}("ok" => true, "result" => ed.last, "dof" => ed.dof,
                             "undo" => length(ed.undo), "redo" => length(ed.redo))
        elseif op == "inspect"
            Dict{String,Any}("ok" => true, "result" => inspect(ed.sketch, Int(req["id"])))
        elseif op == "examples"
            Dict{String,Any}("ok" => true, "result" => [Dict("name" => k, "title" => v[1]) for (k, v) in EXAMPLES])
        elseif op == "example"
            name = string(req["name"])
            haskey(Dict(EXAMPLES), name) || throw(ArgumentError("unknown example $name"))
            execute!(ed, Dict{String,Any}("op" => "load", "document" => todict(Dict(EXAMPLES)[name][2]())))
        else
            execute!(ed, req)
        end
    catch err
        Dict{String,Any}("ok" => false, "op" => op, "error" => sprint(showerror, err))
    end
    changed = get(answer, "ok", false) && haskey(answer, "changes") && !(op in _QUERIES)
    bc = changed ? Dict{String,Any}("broadcast" => true, "changes" => answer["changes"], "solve" => get(answer, "solve", nothing),
                                    "dof" => get(answer, "dof", nothing), "undo" => answer["undo"], "redo" => answer["redo"]) : nothing
    answer, bc
end

include("precompile.jl")

end
