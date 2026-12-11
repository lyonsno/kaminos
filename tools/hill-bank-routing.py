"""Implicit sheet flow over layered bank geometry. All volumes are cubic metres."""
import gzip
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve


class Sheet:
    def __init__(self, raw):
        nodes, edges = raw['nodes'], raw['edges']
        self.a = np.array([e['a'] for e in edges])
        self.b = np.array([e['b'] for e in edges])
        self.inner = self.b >= 0
        self.b = np.maximum(self.b, 0)
        self.sill, self.roof, self.width, self.length = (
            np.array([np.inf if e[k] is None else e[k] for e in edges]) for k in ('sill','roof','width','length'))
        self.area, self.z, self.loose = (np.array([n[k] for n in nodes]) for k in ('area','height','loose'))
        self.ceil = np.array([np.inf if n['roof'] is None else n['roof'] for n in nodes])
        self.sky = np.array([n['sky'] for n in nodes])
        self.column = np.array([n['column'] for n in nodes])
        self.N = len(nodes)
        self.rows = np.r_[np.arange(self.N),self.a,self.a[self.inner],self.b[self.inner],self.b[self.inner]]
        self.cols = np.r_[np.arange(self.N),self.a,self.b[self.inner],self.a[self.inner],self.b[self.inner]]

    def collect(self, ids, weight):
        return np.bincount(ids,weights=weight,minlength=self.N)

    def rates(self, H):
        ha, hb = H[self.a], np.where(self.inner,H[self.b],self.sill)
        diff = ha-hb
        absdiff = np.abs(diff)
        higher = np.maximum(ha,hb)
        depth = np.maximum(0,np.minimum(higher,self.roof)-self.sill)
        # Regularize the derivative only within a micrometre of a level surface.
        smooth = np.hypot(absdiff,1e-6)
        grade = absdiff/np.sqrt(smooth*self.length)
        m = depth**(5/3)*grade/.045
        crit = depth*np.sqrt(9.81*depth)
        q = self.width*np.sign(diff)*np.minimum(m,crit)
        dh = self.width*np.where(m<crit,(5/3)*depth**(2/3)*grade/.045,1.5*np.sqrt(9.81*depth))*(higher<self.roof)
        dd = self.width*(m<=crit)*depth**(5/3)/(.045*np.sqrt(smooth*self.length))*(1-.5*(absdiff/smooth)**2)
        return q,dd+np.where(diff>=0,dh,0),-dd-np.where(diff<0,dh,0)

    def water_step(self, initial, head, dt):
        a,b,ii = self.a,self.b,self.inner
        H = head.copy()
        def evaluate(H):
            depth = np.maximum(0,np.minimum(H,self.ceil)-self.z)
            q,qa,qb = self.rates(H)
            residual = (depth-initial)*self.area + dt*(self.collect(a,q)-self.collect(b[ii],q[ii]))
            return residual,q,qa,qb
        for attempt in range(45):
            F,q,qa,qb=evaluate(H)
            err=np.abs(F).sum()
            if err<2e-10: return H,q
            diag=self.area*np.where(H<self.ceil,1,1e-9)
            data=np.r_[diag,dt*qa,dt*qb[ii],-dt*qa[ii],-dt*qb[ii]]
            matrix=coo_matrix((data,(self.rows,self.cols)),shape=(self.N,self.N)).tocsc()
            delta=spsolve(matrix,-F)
            fraction=1.
            while fraction>1e-7:
                trial=np.maximum(self.z,H+fraction*delta)
                if np.abs(evaluate(trial)[0]).sum()<err:break
                fraction*=.5
            if fraction<=1e-7:break
            H=trial
        raise ArithmeticError(f'implicit water iteration, dt {dt}, residual {err:g}')

    def initialize(self):
        self.head = self.z.copy()
        for k in ('water','mobile','stored','eroded','soaked','passed'):
            setattr(self,k,np.zeros(self.N))
        self.face=np.zeros(len(self.a))
        self.rain=self.drained=self.silt=0.

    def trial(self, rain_depth, step):
        rain=self.sky*rain_depth
        available=np.maximum(0,.30*(self.loose-self.eroded/self.area)-self.soaked)
        infiltration=np.minimum(np.minimum(self.water+rain,.008/3600*step),available)
        head,q=self.water_step(self.water+rain-infiltration,self.head,step)
        return rain,infiltration,head,q

    def accept(self, trial, step):
        rain,infiltration,self.head,q=trial
        self.water=np.maximum(0,np.minimum(self.head,self.ceil)-self.z)
        self.soaked+=infiltration
        self.rain+=np.dot(rain,self.area)
        self.face+=q*step
        a,b,inside=self.a,self.b,self.inner
        src=np.where(q>=0,a,b); dst=np.where(q>=0,b,a)
        amt=np.abs(q)*step; out=self.collect(src,amt); self.passed+=out
        slope=np.minimum(1,np.abs(self.head[a]-np.where(inside,self.head[b],self.sill))/self.length)
        grade=self.collect(src,amt*slope)/np.maximum(out,1e-30)
        self.drained+=np.sum(amt[~inside])
        # Head order is topological for upwind sediment transport. Include
        # incoming sediment in this step even in the narrowest cut cell.
        water_vol=self.water*self.area
        incoming=coo_matrix((amt[inside],(dst[inside],src[inside])),shape=(self.N,self.N)).tocsr()
        order=np.argsort(-self.head,kind='stable')
        self.mobile,silt=transport(order,incoming,water_vol+out,water_vol,out,.075*np.sqrt(grade),grade,step,
                                   self.area,self.loose,self.stored,self.eroded,self.mobile,src,amt,inside)
        self.silt+=silt

    def result(self):
        budget=dict(rain=self.rain,outlet=self.drained,infiltration=np.dot(self.soaked,self.area),
                    remaining=np.dot(self.water,self.area),eroded=self.eroded.sum(),deposit=self.stored.sum(),
                    sedimentOutlet=self.silt,suspended=self.mobile.sum())
        fields=dict(stored=self.stored/self.area,water=self.water,through=self.passed/self.area,
                    eroded=self.eroded/self.area,mobile=self.mobile/self.area)
        return budget,fields,self.face


def route_pair(banks,forcing,dt):
    rain_t=forcing['rainSeconds']; end=rain_t+forcing['recessionSeconds']
    rate=.001*forcing['rainMm']/rain_t
    if not (np.isfinite(dt) and dt>0 and rain_t>0 and end>=rain_t and rate>=0):
        raise ValueError('Invalid storm forcing or time step')
    for bank in banks: bank.initialize()
    t=0.; schedule=[]
    while t<end:
        step=min(dt,(rain_t if t<rain_t else end)-t)
        while True:
            try:
                trial=[bank.trial(rate*step if t<rain_t else 0.,step) for bank in banks]
                break
            except ArithmeticError:
                if step<.05: raise
                step*=.5
        for bank,state in zip(banks,trial): bank.accept(state,step)
        t+=step; schedule.append(step)
    return schedule


def transport(order,inc,wet,water,out,eq,grad,dt,area,loose,stored,eroded,mobile,src,amt,inner):
    C=np.zeros_like(wet);ind,ptr,data=inc.indices,inc.indptr,inc.data
    settle=.0005*dt*area; entrain=.032*out*grad; stock=loose*area-eroded
    for i in order:
        l,r=ptr[i:i+2]; mass=mobile[i]+np.dot(data[l:r],C[ind[l:r]])
        demand=wet[i]*eq[i]-mass
        if demand<0:
            C[i]=(mass+settle[i]*eq[i])/(wet[i]+settle[i])
            stored[i]+=max(0,mass-wet[i]*C[i])
        elif wet[i]>0:
            take=min(entrain[i],demand); old=min(take,stored[i]); fresh=min(take-old,max(0,stock[i]))
            stored[i]-=old;eroded[i]+=fresh;C[i]=(mass+old+fresh)/wet[i]
    return C*water,np.dot(amt[~inner],C[src[~inner]])


def run(out, files, dt):
    out.mkdir(parents=True,exist_ok=True)
    report={'phase':'loading','solver_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'results':[]}
    def save():
        tmp=out/'summary.tmp';tmp.write_text(json.dumps(report,indent=2));tmp.replace(out/'summary.json')
    save()
    try:
        raws=[json.loads(gzip.decompress(f.read_bytes())) for f in files]
        if [r['name'] for r in raws]!=['noReactionOnAttached','production']:
            raise ValueError('Expected the control and contact-feedback banks in order')
        for key in ('forcing','spacing','referenceHash','sources','recipe','nx','nz','x0','z0'):
            if raws[0][key]!=raws[1][key]: raise ValueError(f'Unmatched bank source or settings: {key}')
        banks=[Sheet(raw) for raw in raws]
        report['phase']='routing both banks'; save()
        report['acceptedStepsSeconds']=route_pair(banks,raws[0]['forcing'],dt)
        for f,raw,sh in zip(files,raws,banks):
            budget,fields,face=sh.result()
            budget={k:float(v) for k,v in budget.items()}
            residuals={'water':budget['rain']-budget['outlet']-budget['remaining']-budget['infiltration'],
                       'sediment':budget['eroded']-budget['deposit']-budget['suspended']-budget['sedimentOutlet']}
            if not all(np.isfinite(list(budget.values()))) or max(map(abs,residuals.values()))>2e-6:raise ArithmeticError(residuals)
            d=raw['spacing']; cols=raw['nx']*raw['nz']
            for k,v in fields.items():raw['cells'][k]=(np.bincount(sh.column,weights=v*sh.area,minlength=cols)/d**2).tolist()
            raw['cells']['underDeposit']=(np.bincount(sh.column,weights=fields['stored']*(~sh.sky)*sh.area,minlength=cols)/d**2).tolist()
            covered_a=~sh.sky[sh.a];covered_b=sh.inner & ~sh.sky[sh.b]
            cross=face[covered_a!=covered_b]*np.where(covered_b[covered_a!=covered_b],1,-1)
            raw.update(dt=dt,perSurface={k:v.tolist() for k,v in fields.items()},netFaceM3=face.tolist(),budget=budget,residuals=residuals)
            dest=f"{raw['name']}-{d}-{dt:g}.json.gz"
            (out/dest).write_bytes(gzip.compress(json.dumps(raw,separators=(',',':')).encode()))
            report['results'].append(dict(name=raw['name'],spacing=d,dt=dt,file=dest,budget=budget,residuals=residuals,
              coveredBoundaryNetInM3=float(np.maximum(0,cross).sum()),coveredBoundaryNetOutM3=float(-np.minimum(0,cross).sum()),geometry_sha256=hashlib.sha256(f.read_bytes()).hexdigest()))
            save()
        report['phase']='complete';save()
    except Exception as err:
        report['error']=repr(err);save();raise

if __name__=='__main__':
    run(Path(sys.argv[1]),list(map(Path,sys.argv[3:])),float(sys.argv[2]))
