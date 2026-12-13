# Example sketches offered by the editor.

function _bracket()
    s = Sketch()
    p = [point!(s, x, y) for (x, y) in ((0, 0), (80, 0), (80, 25), (30, 25), (30, 60), (0, 60))]
    e = [segment!(s, p[i], p[mod1(i + 1, 6)]) for i in 1:6]
    constrain!(s, Fix(p[1]), Horizontal(e[1]), Vertical(e[2]), Horizontal(e[3]), Vertical(e[4]),
               Horizontal(e[5]), Vertical(e[6]), Distance(e[1], 80), Distance(e[2], 25),
               Distance(e[5], 30), Distance(e[6], 60))
    inner, _ = fillet!(s, e[3], e[4]; radius = 10)
    outer, _ = fillet!(s, e[1], e[2]; radius = 5)
    chamfer!(s, e[5], e[6]; distance = 6)
    hole = circle!(s, (12, 12), 3)
    constrain!(s, Radius(hole, 3), HorizontalDistance(p[1], center(s, hole), 12),
               VerticalDistance(p[1], center(s, hole), 12))
    linear_pattern(s, [hole], (18, 0), 4)
    solve!(s)
    s
end

function _belt()
    s = Sketch()
    c1, c2 = circle!(s, (0, 0), 20), circle!(s, (70, 10), 12)
    constrain!(s, Radius(c1, 20), Radius(c2, 12), Fix(center(s, c1)))
    tangent_line!(s, c1, c2; near = (35, 30))
    tangent_line!(s, c1, c2; near = (35, -25))
    solve!(s)
    s
end

function _flange()
    s = Sketch()
    o = point!(s, 0, 0)
    rim, bore, bolt = circle!(s, o, 40), circle!(s, o, 12), circle!(s, (28, 0), 4)
    constrain!(s, Fix(o), Radius(rim, 40), Radius(bore, 12), Radius(bolt, 4),
               VerticalDistance(o, center(s, bolt), 0), HorizontalDistance(o, center(s, bolt), 28))
    circular_pattern(s, [bolt], o, 6)
    solve!(s)
    s
end

function _linkage()
    s = Sketch()
    A, D = point!(s, 0, 0), point!(s, 40, 0)
    B, C, P = point!(s, 8, 12), point!(s, 45, 25), point!(s, 30, 35)
    crank, coupler, rocker = segment!(s, A, B), segment!(s, B, C), segment!(s, C, D)
    segment!(s, A, D; construction = true)
    BP, CP = segment!(s, B, P), segment!(s, C, P)
    constrain!(s, Fix(A), Fix(D), Distance(crank, 15), Distance(coupler, 40), Distance(rocker, 30),
               Distance(BP, 30), Distance(CP, 20))
    solve!(s)
    s
end

function _apollonius()
    s = Sketch()
    cs = (circle!(s, (-20, 0), 6), circle!(s, (18, -4), 4), circle!(s, (2, 22), 5))
    for (m, r) in tangent_circles(s, cs...)
        circle!(s, m, r; construction = true)
    end
    s
end

const EXAMPLES = [
    "bracket" => ("Mounting bracket", _bracket),
    "belt" => ("Belt drive (tangent lines)", _belt),
    "flange" => ("Flange with bolt circle", _flange),
    "linkage" => ("Four-bar linkage (drag point B)", _linkage),
    "apollonius" => ("Apollonius circles", _apollonius),
]
