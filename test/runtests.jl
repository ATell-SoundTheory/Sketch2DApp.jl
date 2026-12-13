using Sketch2DApp
using Sketch2D
using HTTP, HTTP.WebSockets
import JSON
using Test

@testset "Sketch2DApp" begin
    s = Sketch()
    segment!(s, (0, 0), (10, 0))
    app = serve(s; port = 0, launch = false)
    base = "http://127.0.0.1:$(app.port)"
    try
        @testset "static files" begin
            r = HTTP.get(base * "/")
            @test r.status == 200 && occursin("text/html", HTTP.header(r, "Content-Type"))
            body = String(r.body)
            @test occursin("<svg id=\"canvas\"", body)
            js = match(r"src=\"\./(assets/[^\"]+\.js)\"", body)[1]
            @test occursin("javascript", HTTP.header(HTTP.get("$base/$js"), "Content-Type"))
            @test HTTP.get("$base/missing.txt"; status_exception = false).status == 404
            @test HTTP.get("$base/..%2FProject.toml"; status_exception = false).status == 404
        end

        @testset "origin check" begin
            @test_throws Exception WebSockets.open("ws://127.0.0.1:$(app.port)/ws"; headers = ["Origin" => "http://evil.example"]) do ws end
        end

        @testset "commands and broadcasts" begin
            origin = ["Origin" => base]
            recv(ws) = JSON.parse(String(WebSockets.receive(ws)))
            WebSockets.open("ws://127.0.0.1:$(app.port)/ws"; headers = origin) do a
                WebSockets.open("ws://127.0.0.1:$(app.port)/ws"; headers = origin) do b
                    WebSockets.send(a, JSON.json(Dict("rid" => 1, "op" => "state")))
                    st = recv(a)
                    @test st["reply"] == 1 && st["ok"] && length(st["result"]["entities"]) == 3 && st["dof"] == 4
                    WebSockets.send(a, JSON.json(Dict("rid" => 2, "op" => "constrain", "constraint" => Dict("type" => "Horizontal", "a" => 3))))
                    r = recv(a)
                    @test r["reply"] == 2 && r["ok"] && r["dof"] == 3
                    bc = recv(b)                         # the other tab hears about it
                    @test bc["broadcast"] && bc["changes"] == r["changes"] && bc["dof"] == 3
                    WebSockets.send(a, JSON.json(Dict("rid" => 3, "op" => "inspect", "id" => 3)))
                    insp = recv(a)["result"]
                    @test insp["id"] == 3 && [x["model"] for x in insp["representations"]] == ["PGA2D", "CGA2D", "LSG2D"]
                    WebSockets.send(a, JSON.json(Dict("rid" => 4, "op" => "examples")))
                    names = [e["name"] for e in recv(a)["result"]]
                    @test "bracket" in names
                    WebSockets.send(b, JSON.json(Dict("rid" => 7, "op" => "parameter", "name" => "width", "expr" => "40")))
                    @test recv(b)["ok"]
                    @test recv(a)["changes"]["parameters"][1]["value"] == 40
                    WebSockets.send(a, JSON.json(Dict("rid" => 8, "op" => "evaluate", "expr" => "width / 2", "kind" => "length")))
                    @test recv(a)["result"] == 20
                    WebSockets.send(b, JSON.json(Dict("rid" => 9, "op" => "example", "name" => "flange")))
                    r = recv(b)
                    @test r["ok"] && r["dof"] == 0
                    @test recv(a)["broadcast"]
                    WebSockets.send(a, JSON.json(Dict("rid" => 5, "op" => "bogus")))
                    r = recv(a)
                    @test !r["ok"] && occursin("unknown command", r["error"])
                    WebSockets.send(a, "not json")         # ignored
                    WebSockets.send(a, JSON.json(Dict("rid" => 6, "op" => "undo")))
                    @test recv(a)["reply"] == 6
                end
            end
            @test app.editor.sketch isa Sketch
        end

        @testset "examples and inspector" begin
            for (name, (title, build)) in Sketch2DApp.EXAMPLES
                sk = build()
                @test !isempty(entities(sk))
                for id in entities(sk)
                    @test Sketch2DApp.inspect(sk, id.n)["kind"] == "entity"
                end
                for c in constraints(sk)
                    @test haskey(Sketch2DApp._FORMULAS, Sketch2DApp.inspect(sk, c.n)["type"])
                end
            end
            @test_throws ArgumentError Sketch2DApp.inspect(Sketch(), 1)
        end
    finally
        close(app)
    end
    @test !isopen(app)
end
