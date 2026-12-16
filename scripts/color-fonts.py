"""Optional offline asset compiler: python scripts/color-fonts.py foldit.woff noto.ttf
Requires fonttools[woff] and shapely>=2.1. Inputs: @fontsource/foldit latin
800 normal and googlefonts/color-fonts fonts/noto-glyf_colr_1.ttf. The regular
JS build uses the checked-in subsets and does not need Python or these inputs.
"""
import base64, json, math, struct, sys
from pathlib import Path
from fontTools import subset
from fontTools.pens.basePen import BasePen
from fontTools.misc.transform import Identity
from fontTools.ttLib import TTFont
from shapely import Polygon, constrained_delaunay_triangles, make_valid

OUT = Path('src/fonts')

class Contours(BasePen):
    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.shape = Polygon()

    def _moveTo(self, pt):
        self.points = [pt]

    def _lineTo(self, pt):
        self.points.append(pt)

    def _qCurveToOne(self, ctrl, end):
        start = self.points[-1]
        curvature = math.hypot(*(a-2*b+c for a,b,c in zip(start,ctrl,end)))
        steps = max(1, math.ceil(math.sqrt(curvature/5)))
        for i in range(1, steps+1):
            t = i/steps
            self.points.append(tuple((1-t)**2*a + 2*t*(1-t)*b + t*t*c
                                     for a,b,c in zip(start,ctrl,end)))

    def _closePath(self):
        if len(self.points) >= 3:
            self.shape = self.shape.symmetric_difference(make_valid(Polygon(self.points)))


def compile_face(path, name, chars):
    font = TTFont(path)
    table = font['COLR'].table
    glyphs = font.getGlyphSet()
    palette = font['CPAL'].palettes[0]
    roots = {r.BaseGlyph:r.Paint for r in table.BaseGlyphList.BaseGlyphPaintRecord}
    scale = 2048/font['head'].unitsPerEm
    data = {}

    def color(stop):
        c = palette[stop.PaletteIndex]
        return c.red, c.green, c.blue, round(c.alpha*stop.Alpha)

    def sampler(p):
        if p.Format in (12,14,16):
            child = sampler(p.Paint)
            inverse = p.getTransform().inverse()
            return lambda x,y: child(*inverse.transformPoint((x,y)))
        if p.Format == 2:
            return lambda x,y: color(p)
        if p.Format not in (4,6):
            raise NotImplementedError
        stops = [(s.StopOffset, color(s)) for s in p.ColorLine.ColorStop]
        def sample(x,y):
            if p.Format == 4:
                dx,dy = p.y2-p.y0, p.x0-p.x2
                t = ((x-p.x0)*dx+(y-p.y0)*dy)/((p.x1-p.x0)*dx+(p.y1-p.y0)*dy)
            else:
                t = (math.hypot(x-p.x1,y-p.y1)-p.r0)/(p.r1-p.r0)
            if t <= stops[0][0]: return stops[0][1]
            for (a,first),(b,last) in zip(stops,stops[1:]):
                if t <= b:
                    return tuple(round(u+(v-u)*(t-a)/(b-a)) for u,v in zip(first,last))
            return stops[-1][1]
        return sample

    def visit(p, transform=Identity):
        if p.Format == 1:
            for layer in table.LayerList.Paint[p.FirstLayerIndex:p.FirstLayerIndex+p.NumLayers]:
                visit(layer, transform)
        elif p.Format in (12,14,16):
            visit(p.Paint, transform.transform(p.getTransform()))
        elif p.Format == 10:
            pen = Contours(glyphs)
            glyphs[p.Glyph].draw(pen)
            sample = sampler(p.Paint)
            def triangle(a,b,c,depth):
                # Refine where linear vertex interpolation misses a gradient.
                pts = [a,b,c]
                for i in range(3):
                    u,v = pts[i],pts[(i+1)%3]
                    mid = tuple((x+y)/2 for x,y in zip(u,v))
                    if depth and max(abs(x+y-2*z) for x,y,z in zip(sample(*u),sample(*v),sample(*mid))) > 24:
                        triangle(u,mid,pts[i-1],depth-1)
                        triangle(mid,v,pts[i-1],depth-1)
                        return
                for pt in pts:
                    x,y = transform.transformPoint(pt)
                    vertices.extend(struct.pack('<hh4B',round(x*scale),round(-y*scale),*sample(*pt)))
            for tri in constrained_delaunay_triangles(pen.shape).geoms:
                triangle(*list(tri.exterior.coords)[:3], 4 if p.Paint.Format != 2 else 0)
        else:
            raise NotImplementedError

    for ch in chars:
        g = font.getBestCmap().get(ord(ch))
        if g not in roots and ch != ' ': continue
        vertices = bytearray()
        try:
            if g in roots: visit(roots[g])
        except NotImplementedError:
            continue  # never cache a partially rendered glyph
        data[ord(ch)] = [round(font['hmtx'][g][0]*scale), base64.b64encode(vertices).decode()]
    sub = subset.Subsetter()
    sub.populate(unicodes=data.keys())
    sub.subset(font)
    font.flavor = 'woff2'
    font.save(OUT / (name+'.woff2'))
    print(name, len(data))
    return {'middle':font['OS/2'].sxHeight*scale/4096, 'glyphs':data}

faces = {'foldit':compile_face(sys.argv[1], 'Foldit', map(chr,range(32,127))),
         'emoji':compile_face(sys.argv[2], 'Noto', '😀😍🤖😎🐱🚀😁😂😃😄😅😆😉😊🙂🙃😜😢😭😡👍👎🎉🔥💡⭐✅❌🌍🐶')}
(OUT/'layers.json').write_text(json.dumps(faces,separators=(',',':'))+'\n')
