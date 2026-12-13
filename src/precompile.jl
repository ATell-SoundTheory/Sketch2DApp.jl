@setup_workload begin
    @compile_workload begin
        app = App(nothing, 0, Editor(), ReentrantLock(), Set{WebSocket}(), String[])
        for req in (Dict{String,Any}("op" => "state"), Dict{String,Any}("op" => "examples"),
                    Dict{String,Any}("op" => "example", "name" => "bracket"), Dict{String,Any}("op" => "inspect", "id" => 7),
                    Dict{String,Any}("op" => "inspect", "id" => 20), Dict{String,Any}("op" => "undo"))
            JSON.json(first(handle(app, req)))
        end
        for (_, (_, build)) in EXAMPLES
            todict(build())
        end
    end
end
