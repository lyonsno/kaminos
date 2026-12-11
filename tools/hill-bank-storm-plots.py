"""Render paired maps from the storm runner summary and archived fields."""
from pathlib import Path
import gzip,json,sys
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import matplotlib.colors as colors
from matplotlib.patches import Rectangle
from matplotlib import patheffects
import numpy as np

root=Path(sys.argv[1] if len(sys.argv)>1 else 'storm')
dest=Path(sys.argv[2] if len(sys.argv)>2 else '.')
dest.mkdir(parents=True,exist_ok=True)
report=json.loads((root/'summary.json').read_text())
if report['phase']!='complete':
 raise ValueError('Both storms must finish before their results can be plotted')
fine=min(e['spacing'] for e in report['results'])
entries={e['name']:e for e in report['results'] if e['spacing']==fine}
def read(key):
 file=root/entries[key]['file']
 with gzip.open(file,'rt') as fd: run=json.load(fd)
 g={k:np.array(a,dtype=float).reshape(run['nz'],run['nx']) for k,a in run['cells'].items()}
 nx=run['nx'];d=run['spacing'];c=np.array([x['column'] for x in run['nodes']]);n=c.size
 count=nx*run['nz']; flow=np.zeros(count); X=np.zeros(count);Z=X.copy()
 for e,f in zip(run['edges'],run['netFaceM3']):
  a,b=e['a'],e['b']; left=int(c[a])
  if b>=0 and c[b]==left: continue
  component=X if e['axis']=='x' else Z
  if b<0:
   flow[left]+=f; component[left]+=f if e['axis']=='x' else -f
   continue
  right=int(c[b]); flow[left if f>0 else right]+=abs(f)
  component[left]+=f; component[right]+=f
 g['runoff']=(flow/d).reshape(g['height'].shape)
 g['qx']=X.reshape(g['height'].shape)
 g['qz']=Z.reshape(g['height'].shape)
 g['stored']*=1000;g['water']*=1000
 return run,g
runs=[read(k) for k in ['noReactionOnAttached','production']]
r,g=runs[0];d=r['spacing'];extent=[r['x0'],r['x0']+d*r['nx'],r['z0'],r['z0']+d*r['nz']]
xx=extent[0]+d*(.5+np.arange(r['nx']));zz=extent[2]+d*(.5+np.arange(r['nz']))
plt.rcParams.update({'font.family':'DejaVu Sans','font.size':11,'axes.titleweight':'bold','text.color':'#1d3032','axes.labelcolor':'#273d40'})
maps={'runoff':colors.LinearSegmentedColormap.from_list('flow',['#eeebe2','#d4e5de','#86c3c8','#439caa','#16627b','#0c354e']),
      'stored':colors.LinearSegmentedColormap.from_list('deposit',['#eeebe2','#f6deae','#f3b65d','#d57530','#973e23','#572523']),
      'water':colors.LinearSegmentedColormap.from_list('pond',['#eeebe2','#c8e5dc','#72c1d0','#258da2','#0b5677','#0a3049'])}
units={'runoff':'Net runoff across cell edges  ·  m³ per metre','stored':'Settled sediment  ·  equivalent thickness in mm','water':'Final surface water depth  ·  mm'}
widths={'runoff':.10,'stored':.035,'water':.5}
full_bounds=(extent[0]-.14,extent[1]+.14,extent[2]-.14,extent[3]+.14)
found=np.where((runs[0][1]['fallen']+runs[1][1]['fallen'])>0)
if not found[0].size: raise ValueError('The rockfall comparison contains no fallen rocks')
close_bounds=(xx[found[1]].min()-1.4,xx[found[1]].max()+1.7,
              max(zz[found[0]].min()-1.4,extent[2]),min(zz[found[0]].max()+1.4,extent[3]))
labels=[f"{len(raw['released'])} slabs fell" for raw,_ in runs]
def plot(path,keys,bounds):
 fig=plt.figure(figsize=(10.8,8.35),facecolor='#faf9f5')
 fig.subplots_adjust(left=.08,right=.96,bottom=.11,top=.90,wspace=.065,hspace=.46)
 axs=fig.subplots(2,2)
 for row,key in enumerate(keys):
  pmax=max(np.nanmax(a[key]) for _,a in runs)
  norm=colors.AsinhNorm(linear_width=widths[key],vmin=0,vmax=pmax)
  for j,(raw,a) in enumerate(runs):
   ax=axs[row,j];ax.set_facecolor('#faf9f5')
   data=np.ma.masked_where(~np.isfinite(a['height']),a[key]);im=ax.imshow(data,origin='lower',extent=extent,interpolation='nearest',norm=norm,cmap=maps[key])
   ax.contour(xx,zz,a['fallen'],levels=[.5],colors='#393f40',linewidths=.9,alpha=.92)
   if key=='runoff':
    stride=8 if bounds==full_bounds else 3;sl=(slice(stride//2,None,stride),slice(stride//2,None,stride));u=a['qx'][sl];v=a['qz'][sl];s=np.hypot(u,v);ok=(s>0)&np.isfinite(a['height'][sl])
    px,pz=np.meshgrid(xx[sl[1]],zz[sl[0]])
    ax.quiver(px[ok],pz[ok],u[ok]/s[ok],v[ok]/s[ok],color='#203c42',alpha=.62,angles='xy',scale_units='xy',scale=1.85 if bounds==full_bounds else 4.5,width=.0024,headwidth=3.8)
   if bounds==full_bounds:
    l,h,b,t=close_bounds;ax.add_patch(Rectangle((l,b),h-l,t-b,fill=False,ec='#5b5750',ls=(0,(3,2)),lw=.75,alpha=.9))
   ax.set_xlim(*bounds[:2]);ax.set_ylim(*bounds[2:]);ax.set_aspect('equal');ax.set_xticks([]);ax.set_yticks([]);[s.set_visible(False) for s in ax.spines.values()]
   if row==0:ax.set_title(labels[j],fontsize=15,pad=10)
   x,y=bounds[0]+.35,bounds[2]+.35;length=3 if bounds==full_bounds else 1
   ax.plot([x,x+length],[y,y],color='#26383e',lw=2.5);ax.text(x,y+.13,f'{length} m',fontsize=9,weight='bold',va='bottom',path_effects=[patheffects.withStroke(linewidth=3,foreground='#faf9f5')])
  left=axs[row,0].get_position();right=axs[row,1].get_position()
  fig.text(.08,left.y0-.043,units[key],fontsize=11,weight='bold')
  cax=fig.add_axes([.59,left.y0-.039,.34,.014]); cb=fig.colorbar(im,cax=cax,orientation='horizontal');cb.outline.set_visible(False)
  ticks=[0,.1,1,5] if key=='runoff' else ([0,.1,1,10] if key=='stored' else [0,1,10,80])
  cb.set_ticks([t for t in ticks if t<=pmax],labels=[str(t) for t in ticks if t<=pmax]);cb.ax.tick_params(length=2,labelsize=9)
 fig.suptitle('Whole bank and lower bench' if bounds==full_bounds else 'At the rockfall and the receiving bench',fontsize=19,weight='bold',x=.08,y=.985,ha='left')
 fig.text(.08,.025,'Black outlines mark fallen rock.'+('  Dashed box marks the close-up.  Arrows follow net water movement.' if bounds==full_bounds else '  Both maps include floors under ledges.'),fontsize=10)
 fig.savefig(dest/path,dpi=142,facecolor=fig.get_facecolor());plt.close(fig)
plot('bank-storm.png',['runoff','stored'],full_bounds)
plot('pile-close.png',['runoff','stored'],close_bounds)
