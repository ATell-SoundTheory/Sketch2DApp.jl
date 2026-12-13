# Geometric algebra details for the inspector panel.

const _FORMULAS = Dict(
    "Coincident" => "q − p = 0",
    "PointOn" => "line: P ∨ L = 0 (PGA incidence, signed distance); circle: |P − c| − r = 0",
    "Midpoint" => "(a + b)/2 − p = 0",
    "Horizontal" => "direction · e₂ = 0",
    "Vertical" => "direction · e₁ = 0",
    "Parallel" => "d₁ ∧ d₂ = 0 (outer product of the directions)",
    "Perpendicular" => "d₁ · d₂ = 0 (inner product of the directions)",
    "Collinear" => "d₁ ∧ d₂ = 0 and the anchor of the second lies on the first",
    "Angle" => "R = exp(−θ I/2): 2⟨R̃d₁R d₂⟩₂ / (1 + ⟨…⟩₀) = 2 tan(δ/2) = 0",
    "Tangent" => "Lie inner product of the oriented cycles (LSG2D, Cl(3,2)): A · B = 0",
    "Concentric" => "c₂ − c₁ = 0",
    "Equal" => "|a| − |b| = 0 (lengths or radii)",
    "Symmetry" => "q − L p L̃ = 0 (PGA2D reflection in the axis L)",
    "Distance" => "|q − p| − d = 0, |P ∨ L| − d = 0 or |b − a| − d = 0",
    "HorizontalDistance" => "x(q) − x(p) − d = 0",
    "VerticalDistance" => "y(q) − y(p) − d = 0",
    "Radius" => "r − r₀ = 0",
    "Diameter" => "2r − d = 0",
    "Fix" => "x − x₀ = 0 for every parameter",
)

_mv(obj) = sprint(show, CliffordGeometry.CliffordAlgebras.prune(CliffordGeometry.multivector(obj); rtol = 1e-10); context = :compact => true)
_obj(obj) = sprint(show, obj)
_rep(name, algebra, obj) = Dict{String,Any}("model" => name, "algebra" => algebra, "object" => _obj(obj), "multivector" => _mv(obj))

"""
    inspect(s::Sketch, n::Integer) -> Dict

Geometric algebra details of the entity, constraint or feature with id `n`: the PGA2D,
CGA2D and LSG2D objects and multivectors of an entity, or the residual formula and the
current residual of a constraint.
"""
function inspect(s::Sketch, n::Integer)
    if haskey(s.entities, n)
        id = Sketch2D._id(n, s.entities[n])
        reps = Any[]
        id isa Union{PointId,LineId,SegmentId} && push!(reps, _rep("PGA2D", "Cl(2,0,1)", pga(s, id)))
        push!(reps, _rep("CGA2D", "Cl(3,1)", cga(s, id)))
        push!(reps, _rep("LSG2D", "Cl(3,2)", cycle(s, id)))
        return Dict{String,Any}("kind" => "entity", "id" => n, "type" => string(Sketch2D.kind(id)), "representations" => reps)
    elseif haskey(s.constraints, n)
        c = s.constraints[n]
        t = string(nameof(typeof(c)))
        return Dict{String,Any}("kind" => "constraint", "id" => n, "type" => t, "formula" => get(_FORMULAS, t, ""),
                                "residual" => residual(s, ConstraintId(n)),
                                "entities" => [e.n for e in Sketch2D._constrained(c)])
    elseif haskey(s.features, n)
        f = s.features[n]
        return Dict{String,Any}("kind" => "feature", "id" => n, "type" => string(nameof(typeof(f))),
                                "sources" => [e.n for e in Sketch2D._sources(f)])
    end
    throw(ArgumentError("no entity, constraint or feature with id $n"))
end
