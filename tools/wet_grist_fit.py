from pathlib import Path
import hashlib
import json

SOURCE_JOB='96f1adc0c368'
SOURCE_SHA='c2ea7725cb60eb2448ec02d4ff486591f0f20b55b2d960ee6610738e49ab7424'
WIDTHS=[64,32,16,8,4,2]
OFFSETS=[0,64,96,112,120,124]
def convert(raw,label):
    import numpy as np
    if raw.shape!=(len(label),8) or label.shape[1]!=3 or (label<0).any():
        raise ValueError('Invalid training rows')
    radii=np.stack([np.sum(raw[:,start:start+2]**2,axis=1) for start in (2,4)],axis=1)
    if (radii>=1).any() or (raw[:,:2]<0).any() or (raw[:,:2]>1).any() or (raw[:,6]<0).any() or (raw[:,6]>5).any():
        raise ValueError('Outside captured ray or footprint domain')
    z=np.sqrt(1-radii)
    levels=np.floor(raw[:,6]+.5).astype(int)
    w=np.asarray(WIDTHS)[levels]
    # The captured float32 stream includes 1.0. The live decoder samples fract(uv).
    xy=np.floor(np.remainder(raw[:,:2],1)*w[:,None])
    xy[:,0]+=np.asarray(OFFSETS)[levels]
    result=np.empty_like(raw)
    result[:,:2]=(xy+.5)/128
    result[:,2:4]=-raw[:,2:4]
    result[:,4]=z[:,0]
    result[:,5:7]=-raw[:,4:6]
    result[:,7]=z[:,1]
    return result,label*z[:,1:2],levels

def json_out(path,data):
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(data,indent=2)+'\n')
    temp.replace(path)

def check(r,job,*,fixed=False):
    def obj(v):return v if isinstance(v,dict) else {}
    def matches(raw,expected):
        return all(type(obj(raw).get(k)) is type(v) and raw[k]==v for k,v in expected.items())
    r=obj(r)
    e=obj(r.get('evidence'))
    guide=dict(train=128,test=64,samples=16,bounces=1)
    cap=dict(tileSize=1,referenceHeight=.32033283551458913,resolution=64)
    if (not job or not matches(r,dict(job=job,status='completed',phase='complete')) or
        obj(r.get('files')).get('source.json')!=SOURCE_SHA or r.get('mipWidths')!=WIDTHS or
        not all(type(n) is int for n in r['mipWidths']) or not matches(r.get('cap'),cap) or
        not matches(r.get('guide'),guide) or
        not matches(e,dict(route='hardware',authority='hardware-execution')) or
        not matches(e.get('adapterInfo'),dict(vendor='apple',isFallbackAdapter=False))):
        raise ValueError('Wrong or incomplete wet Grist capture, hardware or sampling settings')
    if fixed:
        if r.get('viewModes')!=['front','side']:raise ValueError('Missing fixed capture views')
    elif (r.get('viewModes',['mixed'])!=['mixed'] or
          not matches(r,dict(bounces=3,sourceChanged=True,trainingRows=2048000,trainingSamples=8,heldoutSamples=32))):
        raise ValueError('Wrong or incomplete wet Grist transport')
    return r

def params(p):
    import mlx.core as mx
    zero=mx.zeros_like(p[...,0:1])
    return mx.concatenate([zero]*3+[p[...,3:4]]*3+[p[...,:2]]+[p[...,2:3]**2]*2+[zero],axis=-1)

def fit_guide(y,v,l,steps,flat=False):
    """Fit a single isotropic specular lobe to the measured, projected specular term."""
    import mlx.core as mx
    from fitted_reflectance import response
    if y.shape[1]!=len(v) or v.shape!=l.shape or not steps:raise ValueError('guide dimensions')
    # Scale F0 by ten in parameter space for similar Adam step magnitudes.
    scale=mx.array([1.,1.,1.,.1])
    p=mx.broadcast_to(mx.array([0.,0.,.52,.18]),(1 if flat else len(y),1,4))
    def loss(p,view,light,target):
        diff=mx.log1p(80*response(params(p*scale),view,light)[...,0])-target
        return mx.mean(diff*diff)+.008*mx.mean(p[...,:2]**2)
    grad=mx.grad(loss)
    slope=0. if flat else 1.5
    lo=mx.array([-slope,-slope,.14,0.]);hi=mx.array([slope,slope,1.,1.])
    def update(p,m,r,idx,view,light,target):
        g=grad(p,view,light,target)
        m=.9*m+.1*g;r=.999*r+.001*g*g
        step=.025*(.55+.45*mx.cos(idx*3.14159265/steps))
        p=mx.clip(p-step*m/(1-.9**idx)/(mx.sqrt(r/(1-.999**idx))+1e-10),lo,hi)
        return p,m,r
    step=mx.compile(update) if mx.default_device()==mx.gpu else update
    m,r=mx.zeros_like(p),mx.zeros_like(p)
    target=mx.log1p(y*80)
    for i in range(steps):
        p,m,r=step(p,m,r,mx.array(float(i+1)),v,l,target)
        mx.eval(p,m,r)
    return p*scale

def check_views(front,side):
    import numpy as np
    if (front.shape!=(192,4) or side.shape!=front.shape or np.any(front[:,:2]) or
        np.any(side[:,1]) or not np.allclose(side[:,0],.3420201433) or
        not np.array_equal(front[:,2:],side[:,2:]) or (np.sum(front[:,2:]**2,axis=1)>=1).any()):
        raise ValueError('Require fixed front and 20 degree views with identical lights')

def fit(capture,job,out,report,publish,*,fixed=False):
    import os,subprocess
    import numpy as np
    if not os.getenv('GREENROOM_JOB_ID'):raise RuntimeError('Greenroom admission required')
    report.update(commit=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip(),capture=str(capture))
    r=json.loads((capture/'report.json').read_bytes())
    check(r,job,fixed=fixed)
    dry=Path(r['input'])
    def sha(b):return hashlib.sha256(b).hexdigest()
    def data(name,n,*,original=False):
        raw=((dry if original else capture)/name).read_bytes()
        expected=r['files'][name] if original else r['outputs'][name]['sha256']
        if sha(raw)!=expected:raise ValueError('Wrong data '+name)
        a=np.frombuffer(raw,'<f4').reshape(-1,n)
        if not np.isfinite(a).all():raise ValueError('Invalid data '+name)
        return a
    wet=sha((capture/'wet.json').read_bytes())
    if wet!=r['outputs']['wet.json']['sha256'] or wet==SOURCE_SHA:raise ValueError('Expected wet specimen')
    import mlx.core as mx
    import mlx.nn as nn
    import mlx.optimizers as optim
    from neural_appearance_mlx import Appearance,appearance_response_loss,appearance_learning_rate
    from fitted_reflectance import response
    if not mx.metal.is_available():raise RuntimeError('Metal unavailable')
    mx.set_default_device(mx.gpu)
    meta=dict(sourceSHA256=wet,drySHA256=SOURCE_SHA,rayJob=SOURCE_JOB,sourceJob=job,job=report['job'],
              material='Wet Grist · conformal water film',roughness=.26,ior=1.333)
    report.update(phase='guide',device=str(mx.default_device()),source=meta,levels=[],steps=1000,batch=2048)
    publish()
    prefix='front-' if fixed else ''
    angles=data(prefix+'pairs.f32',4)
    if fixed:
        report.update(steps=None,batch=None,fitViewDegrees=0,transferDegrees=20)
        side=data('side-pairs.f32',4)
        check_views(angles,side)
    def direction(xy):
        return np.column_stack((-xy,np.sqrt(1-(xy**2).sum(axis=1))))
    view=mx.array(direction(angles[:,:2]))
    light=mx.array(direction(angles[:,2:]))
    def raw(name,a):
        b=np.asarray(a,dtype='<f4').tobytes()
        with (out/name).open('xb') as f:f.write(b)
        return dict(url=name,sha256=sha(b))
    guides=[];smooth=[]
    for i,w in enumerate(WIDTHS):
        w=int(w)
        y=mx.array(data(prefix+'spec-%d.f32'%i,len(angles)))*light[:,2]
        if y.shape!=(w*w,192):raise ValueError('Wrong guide capture')
        def train(flat):return fit_guide(y[:,:128],view[:128],light[:128],steps=140,flat=flat)
        p=train(False);constant=train(True)
        def error(p,view=view,y=y):
            a=np.asarray(response(params(p),view[128:],light[128:])[...,0]);t=np.asarray(y[:,128:])
            if not np.isfinite(a).all() or not t.max()>0:raise ValueError('Empty guide validation')
            return dict(mae=float(np.abs(a-t).mean()),rms=float(np.sqrt(np.mean((a-t)**2))),
                        logRms=float(np.sqrt(np.mean((np.log1p(a*80)-np.log1p(t*80))**2))))
        grid=np.array(p).reshape(w,w,4)
        guide=raw(f'guide-{i}.f32',grid)
        flat=np.array(constant).ravel()
        smooth.append(flat.tolist())
        guides.append(guide)
        report['levels'].append(dict(width=w,guide=guide,flat=flat.tolist(),fittedError=error(p),flatError=error(constant),
            quantiles=np.percentile(grid,[10,50,90],axis=(0,1)).tolist()))
        if fixed:
            other=mx.array(data('side-spec-%d.f32'%i,len(side)))*light[:,2]
            if other.shape!=y.shape:raise ValueError('Missing transfer data')
            sv=mx.array(direction(side[:,:2]))
            report['levels'][-1].update(transferFitted=error(p,sv,other),transferFlat=error(constant,sv,other))
        publish()
    if fixed:
        report.update(status='completed',phase='complete')
        return
    report.update(phase='neural',checkpoints=[])
    q=data('fresh-training-queries.f32',8,original=True);t=data('training.f32',3)
    hq,ht,level=convert(data('heldout-queries.f32',8,original=True),data('heldout.f32',3))
    if len(q)!=2048000 or len(t)!=len(q) or len(hq)!=2048 or not t.max()>0:raise ValueError('Wet corpus incomplete')
    model=Appearance(128,32,41,recipe='published-direct',hidden_layers=[32,32])
    opt=optim.Adam(learning_rate=.001,eps=1e-7)
    def loss(m,q,t):return appearance_response_loss(m(q),t,'L1WithPowerLog',3.)
    gradient=nn.value_and_grad(model,loss)
    def snapshot(step):
        pred=np.array(model(mx.array(hq)))
        if not np.isfinite(pred).all():raise ValueError('Invalid checkpoint')
        np.save(out/f'heldout-{step}.npy',pred)
        scores=dict(step=step,heldoutProjectedMAE=float(np.abs(pred-ht).mean()),byLOD=[float(np.abs(pred[level==i]-ht[level==i]).mean()) for i in range(6)])
        atlas=np.array(model.latents).reshape(128,128,8)
        levels=[]
        for i,(w,x) in enumerate(zip(WIDTHS,OFFSETS)):
            levels.append(dict(width=int(w),height=int(w),**raw(f'latent-{step}-{i}.f32',atlas[:w,x:x+w])))
        bundle=model.checkpoint();bundle['latents']['num_mip_levels']=len(levels)
        bundle['kaminos']=dict(schema='kaminos.neural-appearance.bundle.v1',response='projected-bsdf',
            filtering='nearest-authored-texel-mip',levels=levels,provenance=dict(**meta,step=step),
            specularGuide=dict(schema='kaminos.specular-guide.v1',levels=guides,flat=smooth))
        file=out/f'wet-{step}.model'
        json_out(file,bundle);scores['sha256']=sha(file.read_bytes())
        report['checkpoints'].append(scores);publish()
    snapshot(0)
    for i in range(1000):
        batch=slice(i*2048,(i+1)*2048)
        qb,tb,_=convert(q[batch],t[batch])
        opt.learning_rate=appearance_learning_rate(i,1000,.001,.01)
        val,grad=gradient(model,mx.array(qb),mx.array(tb));opt.update(model,grad);mx.eval(model.parameters(),opt.state,val)
        if (i+1)%250==0:snapshot(i+1)
    report.update(phase='reference',slices={});publish()
    for key,(v,l) in r['views'].items():
        yy,xx=np.indices((128,128))
        a=np.zeros((128**2,8),'f4');a[:,:2]=np.column_stack((xx.ravel()+.5,yy.ravel()+.5))/128
        a[:,2:4],a[:,4:6]=v,l
        qa,ta,_=convert(a,data(key+'-wet.f32',3))
        pred=np.array(model(mx.array(qa))).reshape(128,128,3)
        if not np.isfinite(pred).all():raise ValueError('Invalid slice')
        np.save(out/(key+'.npy'),pred)
        contrast=lambda x:float(np.abs(np.diff(x.reshape(128,128,3),axis=1)).mean())
        report['slices'][key]=dict(contrast=contrast(pred),target=contrast(ta))
    report.update(status='completed',phase='complete')

if __name__=='__main__':
    import sys,os,traceback
    args=sys.argv[1:]
    fixed=len(args)==4 and args[2]=='--fixed-views'
    if (len(args)!=3 and not fixed) or any(not a or a.startswith('-') for a in (args[0],args[1],args[-1])):
        raise SystemExit('Expected capture job [--fixed-views] destination')
    source=Path(args[0])
    out=Path(args[-1])
    if out.resolve()==source.resolve():raise SystemExit('Source and destination coincide')
    out.mkdir(exist_ok=True,parents=True)
    if any(out.iterdir()):raise SystemExit('A fresh output directory is required')
    report=dict(phase='admission',status='running',job=os.getenv('GREENROOM_JOB_ID'))
    def publish():json_out(out/'report.json',report)
    with (out/'report.json').open('x') as f:json.dump(report,f)
    try:
        if not report['job']:raise RuntimeError('Greenroom admission required')
        report['phase']='dependencies'
        import numpy
        report['phase']='source'
        fit(source,args[1],out,report,publish,fixed=fixed)
    except BaseException:
        report.update(status='failed',error=traceback.format_exc())
        raise
    finally:publish()
