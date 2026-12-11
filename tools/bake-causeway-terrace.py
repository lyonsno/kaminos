"""Bake the seed-73 area-feedback front and a periodically exposed step.
Coordinates in the construction are x, z, and downward depth. One lateral unit
is the mean column spacing. The saved mesh scales to the requested tile/relief.
"""
import base64
import json
import math
import struct
import subprocess
from itertools import product
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PITCH = 4
EPS = 2e-10
STEPS = 40
# The two exchanged contacts were observed on the uncut periodic front.
UPPER, LOWER = (3, 11), (6, 7)
regions = ['upper', 'riser', 'lower', 'joint', 'backing']

def dot(a, b):
    return sum(x*y for x,y in zip(a,b))

def cross(a,b):
    return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]

def delta(a,b):
    return [x-y for x,y in zip(a,b)]

def clip(poly,n,b):
    inside=[]
    crossings=[]
    for a,c in zip(poly,poly[1:]+poly[:1]):
        da,dc=dot(a,n)-b,dot(c,n)-b
        if da<=EPS: inside.append(a)
        if (da < -EPS and dc > EPS) or (da > EPS and dc < -EPS):
            point=[x+da/(da-dc)*(y-x) for x,y in zip(a,c)]
            inside.append(point)
            crossings.append(point)
        elif abs(da)<=EPS:
            crossings.append(a)
    return inside,crossings

def cut(solid,n,b,label):
    values=[dot(p,n)-b for _,face in solid for p in face]
    if not values or min(values)>=-EPS: return []
    if max(values)<=EPS: return solid
    faces=[]; boundary={}
    for tag,face in solid:
        poly,points=clip(face,n,b)
        if len(poly)>=3: faces.append((tag,poly))
        for p in points: boundary[tuple(round(c,9) for c in p)]=p
    ring=list(boundary.values())
    if len(ring)>=3:
        center=[sum(k)/len(ring) for k in zip(*ring)]
        u=delta(ring[0],center); v=cross(n,u)
        # Scale v to the length of u to get an orthogonal planar basis.
        v=[x/math.hypot(*n) for x in v]
        ring.sort(key=lambda p: math.atan2(dot(delta(p,center),v),dot(delta(p,center),u)))
        faces.append((label,ring))
    return faces

def box(lo,hi):
    vertices=list(product(*zip(lo,hi)))
    return [(None,[vertices[i] for i in face]) for face in
            ((0,1,3,2),(4,6,7,5),(0,4,5,1),(2,3,7,6),(0,2,6,4),(1,5,7,3))]

js="""import {createCausewaySource} from './causeway-source.mjs';
const {columns}=createCausewaySource({layoutJitter:.9, seed:73});
console.log(JSON.stringify(columns.map(({x,z,level,tone})=>[x/.03,z/.03,level,tone])));"""
raw=json.loads(subprocess.check_output(['node','--input-type=module','-e',js],cwd=ROOT))
sites=[r[:2] for r in raw]
images=[(j,x+i*PITCH,z+k*PITCH) for j,(x,z) in enumerate(sites) for i,k in product(range(-1,2),repeat=2)]

def front(weights):
    cells=[]; seams={}
    for i,(x,z) in enumerate(sites):
        poly=[[x-2,z-2],[x+2,z-2],[x+2,z+2],[x-2,z+2]]
        for j,gx,gz in images:
            if i==j: continue
            poly,_=clip(poly,[gx-x,gz-z],(gx*gx+gz*gz-x*x-z*z+weights[i]-weights[j])/2)
        cells.append(abs(sum(a[0]*b[1]-a[1]*b[0] for a,b in zip(poly,poly[1:]+poly[:1])))/2)
        for a,b in zip(poly,poly[1:]+poly[:1]):
            mid=[(u+v)/2 for u,v in zip(a,b)]
            def score(g): return (mid[0]-g[1])**2+(mid[1]-g[2])**2-weights[g[0]]
            pair=tuple(sorted(g[0] for g in sorted(images,key=score)[:2]))
            if i==pair[0]: seams[pair]=[a,b]
    assert abs(sum(cells)-PITCH**2)<1e-7
    return cells,seams

def bake():
    weights=[0.]*len(sites); history=[]; transition=None
    for step in range(STEPS+1):
        areas,seams=front(weights)
        history.append(weights)
        if step==0: assert UPPER in seams and LOWER not in seams
        if transition is None and LOWER in seams:
            transition=(step,seams[LOWER])
        if step==STEPS: assert UPPER not in seams and LOWER in seams
        weights=[w+.055*(1-a) for w,a in zip(weights,areas)]

    step,edge=transition
    origin=[sum(k)/2 for k in zip(*edge)]
    ids=UPPER+LOWER
    points=[]
    for i in ids:
        x,z=sites[i]
        points.append(min(([x+a,z+b] for a,b in product((-4,0,4),repeat=2)),key=lambda p:math.dist(p,origin)))
    rows=[]; rhs=[]
    for i,(x,z) in zip(ids[1:],points[1:]):
        j=ids[0]; sx,sz=points[0]
        a=history[step-1][j]-history[step-1][i]
        b=history[step][j]-history[step][i]
        rows.append([2*(x-sx),2*(z-sz),a-b])
        rhs.append(x*x+z*z-sx*sx-sz*sz+a)
    def det(m): return dot(m[0],cross(m[1],m[2]))
    def solve(col):
        matrix=[row[:] for row in rows]
        for row,v in zip(matrix,rhs):row[col]=v
        return det(matrix)/det(rows)
    origin=[solve(0),solve(1)]
    tie=step-1+solve(2)
    assert step-1<=tie<=step
    # Bring the exchange into the center of the material chart.
    def wrap(x): return (x+2)%4-2
    centers=[[wrap(x-origin[0]),wrap(z-origin[1])] for x,z in sites]
    wraps=list(product((-4,0,4),repeat=2))
    neighbors=[(j,x+dx,z+dz) for j,(x,z) in enumerate(centers) for dx,dz in wraps]
    # Re-evaluate every front step up to the exchange; smooth later growth
    # is sampled more sparsely. Each interval is an exact affine power cell.
    levels=[(0.,history[0])]+[(.12+.8*k/STEPS,history[k]) for k in [0,3,6,9,10,11,12,16,24,32,40]]+[(1.42,history[-1])]
    aperture=.009
    tris=[]
    def emit(poly,rock,region,adj,shade):
        for k in range(1,len(poly)-1):
            tri=[poly[0],poly[k],poly[k+1]]
            if math.hypot(*cross(delta(tri[1],tri[0]),delta(tri[2],tri[0])))<1e-10: continue
            tris.append((tri,rock,regions.index(region),adj,shade))
    # A narrow shoreward drop and a broad return farther back form one tile.
    ramp=.054
    ref=.12+.8*tie/STEPS
    offset=-(ref-.08)/(.92-.08)*ramp
    xs=[-2,-1.5,-1,-.5,0,.5,1,1.5,2]
    def coast(x): return .14*math.sin(x*math.pi/2)-.065*math.sin(x*math.pi)
    for i,(cx,cz) in enumerate(centers):
      for ox,oz in wraps:
        x,z=cx+ox,cz+oz
        if abs(x)>3.15 or abs(z)>3.15: continue
        for (t0,w0),(t1,w1) in zip(levels,levels[1:]):
          cell=box([-2,-2,t0],[2,2,t1])
          planes=[]
          ordered=sorted(neighbors,key=lambda g:(g[1]-x)**2+(g[2]-z)**2)
          for j,gx,gz in ordered:
            dx,dz=gx-x,gz-z
            dist=math.hypot(dx,dz)
            if dist<EPS: continue
            change=((w1[i]-w1[j])-(w0[i]-w0[j]))/(2*(t1-t0))
            n=[dx/dist,dz/dist,-change/dist]
            b=((gx*gx+gz*gz-x*x-z*z+w0[i]-w0[j])/2-change*t0)/dist-aperture
            cell=cut(cell,n,b,('joint',j))
            if not cell: break
            planes.append((n,b,j))
          if not cell: continue
          # A plane can only form an edge bevel if the joint is close.
          corners=[p for _,poly in cell for p in poly]
          near=[(n,b,j) for n,b,j in planes if max(dot(p,n) for p in corners)>b-.10]
          xmin,xmax=min(p[0] for p in corners),max(p[0] for p in corners)
          for xa,xb in zip(xs,xs[1:]):
            if xb<=xmin+EPS or xa>=xmax-EPS: continue
            strip=cut(cut(cell,[-1,0,0],-xa,None),[1,0,0],xb,None)
            m=(coast(xb)-coast(xa))/(xb-xa)
            intercept=coast(xa)-m*xa
            # q = z - coast(x)
            for cycle in (-4,0,4):
              breaks=[(offset-2,.08),(offset,.08),(offset+ramp,.92),(offset+1.48,.92),(offset+1.82,.08),(offset+2,.08)]
              for (q0,h0),(q1,h1) in zip(breaks,breaks[1:]):
                q0+=cycle; q1+=cycle
                p=cut(cut(strip,[m,-1,0],-q0-intercept,None),[-m,1,0],q1+intercept,None)
                if not p: continue
                slope=(h1-h0)/(q1-q0)
                region='riser' if slope else ('upper' if h0<.5 else 'lower')
                # A slight coherent tilt and individual wear make both treads rock surfaces.
                tilt=.022*math.sin(i*1.71); lean=.025*math.cos(i*2.23)
                n=[-slope*m+tilt,slope+lean,-1]
                b=slope*(intercept+q0)-h0+x*tilt+z*lean-.065*(raw[i][2]-.5)
                p=cut(p,n,b,(region,-1))
                for wall,limit,j in near:
                    # Round the shoulders with two successively steeper bevels.
                    for grade,drop in ((.45,.036),(1.6,.060)):
                        normal=[u+grade*v for u,v in zip(n,wall)]
                        p=cut(p,normal,b+grade*limit-drop,(region,j))
                for tag,poly in p:
                    if tag is None: continue
                    name,adj=tag
                    shade=round(5+12*raw[i][3])+ (0 if name=='joint' else 5)
                    emit(poly,i,name,adj,shade)
    emit([[ -2,-2,1.42],[-2,2,1.42],[2,2,1.42],[2,-2,1.42]],-1,'backing',-1,2)
    return weather_surface(tris,centers),dict(kind='periodic-area-feedback', seed=73,layoutJitter=.9,sites=centers,
                     levels=[{'depth':h,'weights':w} for h,w in levels],
                     exchange=dict(upper=UPPER,lower=LOWER,step=step,chartUV=[.5,.5],depth=ref),
                     baseDepth=1.42,apertureHalfWidths=aperture)

def weather_surface(triangles,centers):
    # Split all incident faces on the same periodic piecewise-linear wear field.
    # Thus the rounded dish, mineral relief and sloping lips meet on the riser
    # even where different construction slabs produced the incident faces.
    from functools import lru_cache
    from math import floor, ceil, sin, cos, exp
    density=5 # five mineral samples per mean column spacing
    @lru_cache(None)
    def depth_at(i,k,l):
        x,z=k/density,l/density
        cx,cz=centers[i]
        dx,dz=(x-cx+2)%4-2,(z-cz+2)%4-2
        dish=.105*exp(-8.5*(dx*dx+dz*dz))
        u,v=math.pi*x/2,math.pi*z/2
        grain=.011*(sin(7*u+3*v)*cos(5*v-u)+.55*cos(9*v-4*u+i))
        return dish+grain
    def apply(p,rock,k,l,upper):
        x,z,t=p
        u,v=x*density-k,z*density-l
        a,b=depth_at(rock,k,l),depth_at(rock,k+1,l+1)
        if upper:
            c=depth_at(rock,k,l+1)
            extra=a*(1-v)+c*(v-u)+b*u
        else:
            c=depth_at(rock,k+1,l)
            extra=a*(1-u)+c*(u-v)+b*v
        return [x,z,min(1.42,t+extra)]
    result=[]
    for tri,rock,region,adj,shade in triangles:
        if rock<0:
            result.append((tri,rock,region,adj,shade));continue
        xs,zs,_=zip(*tri)
        for k in range(floor(min(xs)*density),max(floor(min(xs)*density)+1,ceil(max(xs)*density))):
          for l in range(floor(min(zs)*density),max(floor(min(zs)*density)+1,ceil(max(zs)*density))):
            piece=tri
            for n,b in (([-1,0,0],-k/density),([1,0,0],(k+1)/density),
                        ([0,-1,0],-l/density),([0,1,0],(l+1)/density)):
                piece,_=clip(piece,n,b)
                if len(piece)<3: break
            if len(piece)<3: continue
            for upper in (False,True):
                sign=1 if upper else -1
                face,_=clip(piece,[sign,-sign,0],sign*(k-l)/density)
                # A face coincident with a diagonal belongs to only one half.
                if not upper and all(abs((p[0]-p[1])*density-(k-l))<EPS for p in piece):continue
                points=[apply(p,rock,k,l,upper) for p in face]
                for idx in range(1,len(points)-1):
                    verts=[points[0],points[idx],points[idx+1]]
                    if math.hypot(*cross(delta(verts[1],verts[0]),delta(verts[2],verts[0])))>1e-9:
                        result.append((verts,rock,region,adj,shade))
    return result

def save(tris,formation):
    index={}; vertices=[]; faces=bytearray()
    for tri,rock,region,adj,shade in tris:
        ids=[]
        for x,z,t in tri:
            key=tuple(round(v,8) for v in (x/4,-t,z/4))
            if key not in index:
                index[key]=len(vertices);vertices.append(key)
            ids.append(index[key])
        faces.extend(struct.pack('<IIIbbBB',*ids,rock,adj,region,shade))
    packed=b''.join(struct.pack('<fff',*p) for p in vertices)
    encode=lambda b:base64.b64encode(b).decode()
    text='// Generated by python3 tools/bake-causeway-terrace.py\n'
    for key,value in [('formation',formation),('regions',regions),('vertices',encode(packed)),('faces',encode(faces))]:
        text+='export const '+key+' = '+json.dumps(value,separators=(',',':'))+';\n'
    (ROOT/'causeway-terrace-data.mjs').write_text(text)
    print(len(vertices),'vertices,',len(tris),'triangles. Exchange',formation['exchange'])

if __name__=='__main__': save(*bake())
