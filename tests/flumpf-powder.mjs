// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFacetInspection} from '../ash/facet-response.mjs';
import {MeshStandardNodeMaterial,TSL} from '../lib/three.webgpu.js';
import {withKaminosGpu,evalWgslBatch} from '../tools/shader-herder.mjs';

test('powder controls keep a common scale in the lamp comparison and restore the original views',()=>{
  const inspection=createFacetInspection();
  assert.equal(inspection.read().reduction,1,'missing independent ridge reduction');
  const source=inspection.track(new MeshStandardNodeMaterial(),true,TSL.vec2(0),TSL.float(1));
  const root={children:[{material:source}]};
  const right=()=>inspection.drawIntegral(root,()=>root.children[0].material.outputNode);
  try{
    const first=source.outputNode;
    inspection.set('fit');
    const projected=source.outputNode;
    inspection.configure({reduction:10});
    assert.throws(()=>inspection.configure({reduction:0}));
    inspection.set('response');
    assert.ok(source.outputNode && source.outputNode!==projected,
      "the left pane must project the same filtered slopes as the right");
    const powder=right();
    assert.ok(powder && powder!==projected);
    inspection.set('scale');
    assert.notEqual(source.outputNode,powder);
    assert.equal(right(),powder);
    inspection.set('powder');
    assert.equal(source.outputNode,powder);
    inspection.set('compare');
    assert.equal(source.outputNode,first);
    assert.equal(inspection.read().reduction,10);
  }finally{source.dispose();}
});

test('production rough diffuse obeys lamp exchange, horizon, shear and the Lambert limit',async()=>{
  const {powderWGSL}=await import('../ash/powder-response.mjs');
  assert.ok(powderWGSL,'no powder response for the native bed');
  const body='return ashPowder(vec3f(sqrt(1.-arg0*arg0)*arg2,0.,arg0),vec3f(sqrt(1.-arg1*arg1),0.,arg1),arg3,vec2f(arg4,0.));';
  const inputs=[[.173648,1,1,.48,0],[1,.173648,1,.48,0],[.3,.4,1,0,0],
    [0,.1,1,.5,0],[.1,0,1,.5,0],[.2,.3,1,.48,.6],[.2,.3,1,.48,-.6],
    [.3,.2,1,.48,-.6],[.2,.3,-1,.48,-.6],[.2,.3,1,.14,0],[.2,.3,1,.48,0]];
  function check([a,b,s,l,v,along,across,reverse,back,fine,rough]){
    assert.ok(Math.abs(a/.173648-b)<1e-5,'light exchange');
    assert.ok(Math.abs(s-.3)<1e-6 && l===0 && v===0);
    assert.ok(across>along && across>back && back>=0);
    assert.ok(Math.abs(across/.2-reverse/.3)<1e-5);
    assert.ok(rough>fine);
  }
  const options={argTypes:Array(5).fill('f32'),returnType:'f32',inputs,preamble:powderWGSL,body};
  await withKaminosGpu(async ctx=>{
    check(await evalWgslBatch(ctx,options));
    const bad=await evalWgslBatch(ctx,{...options,body:body.slice(0,-1)+'*arg1;'});
    assert.throws(()=>check(bad),/exchange/);
  },{wgslSources:[{label:'ash diffuse',entryPoint:'main',code:powderWGSL+
    '@compute @workgroup_size(1) fn main(){_=ashPowder(vec3f(1.),vec3f(1.),.48,vec2f(0.));}'}]});
});

test('a pixel retains mean tilt and transfers the remaining slope variance into the diffuse response',async()=>{
  const {ridgeWGSL}=await import('../ash/powder-response.mjs');
  assert.ok(ridgeWGSL,'no footprint integration');
  const inputs=[[0,1],[.0001,1],[1,1],[4,1],[40,1],[1,0]];
  const body='return ashRidges(vec2f(2.23,-1.78),vec2f(arg0,0.),vec2f(0.,arg0),vec2f(0.),1.,arg1);';
  await withKaminosGpu(async ctx=>{
    const rows=await evalWgslBatch(ctx,{argTypes:['f32','f32'],returnType:'vec3<f32>',inputs,preamble:ridgeWGSL,body});
    assert.ok(rows.flat().every(Number.isFinite));
    assert.ok(Math.hypot(...rows[0].slice(0,2))>.001);
    for(let i=0;i<2;i++)assert.ok(Math.abs(rows[0][i]-rows[1][i])<1e-5);
    // Squared residual width is the missing variance of a box-averaged
    // cubic spline derivative over one, four or forty knot intervals.
    for(const [i,loss] of [[0,0],[2,13/48],[3,1-151/1680],[4,1-151/168000]])
      assert.ok(Math.abs(rows[i][2]**2-loss)<2e-5,JSON.stringify(rows));
    assert.deepEqual(rows[5],[0,0,1]);
  },{wgslSources:[{label:'filtered ridges',entryPoint:'main',code:ridgeWGSL+
    '@compute @workgroup_size(1) fn main(){_=ashRidges(vec2f(1.),vec2f(1.),vec2f(1.),vec2f(0.),1.,1.);}'}]});
});

test('the powder response includes diffuse returns and stays reciprocal about the bed through a tilted horizon',async()=>{
  const {powderWGSL}=await import('../ash/powder-response.mjs');
  // About the bed, not the perturbed normal. The 10 degree lamp falls
  // behind the center slope in case two. Some unresolved grains still see it.
  // Convert radiance to a contribution per bed area with the visible
  // projected area. At zero tilt use the same local and total spread.
  const body=`
    let a=vec3f(.98480775,0.,.17364818);
    let b=vec3f(0.,0.,1.);
    let t=vec2f(arg0,0.);
    let s=vec2f(arg1,0.);
    let width=select(.6,.48,arg0==0.);
    return vec3f(ashBedReturn(a,b,t,.48,s,.72,width)/a.z,
                 ashBedReturn(b,a,t,.48,s,.72,width),
                 ashVisibleReturn(a,b,t,0.,s,.72,0.));`;
  await withKaminosGpu(async ctx=>{
    const rows=await evalWgslBatch(ctx,{argTypes:['f32','f32'],returnType:'vec3<f32>',
      inputs:[[0,0],[-.35,.4],[.35,.4],[0,.4]],preamble:powderWGSL,body});
    for(const [l,v] of rows)assert.ok(l>0 && Math.abs(l-v)<2e-5);
    assert.ok(rows[0][0]>.84 && rows[0][0]<1);
    assert.ok(rows[1][0]<rows[3][0] && rows[2][0]>rows[3][0]);
    assert.ok(Math.abs(rows[0][2]-.17364818)<1e-6);
  },{wgslSources:[{label:'worked powder',entryPoint:'main',code:powderWGSL+
    '@compute @workgroup_size(1) fn main(){_=ashVisibleReturn(vec3f(1.),vec3f(1.),vec2f(0.),.48,vec2f(0.),.72,.6);}'}]});
});

test('under a vertical lamp a grazing eye does not paint the ridges, and opposite azimuths retain raking contrast',async()=>{
  const {powderWGSL}=await import('../ash/powder-response.mjs');
  const body=`
    let up=vec3f(0.,0.,1.);
    let low=vec3f(.9539392,0.,.3);
    let back=vec3f(-.9539392,0.,.3);
    let t=vec2f(arg0,0.);
    return vec3f(ashVisibleReturn(up,low,t,.15,vec2f(0.),.72,.26),
                 ashVisibleReturn(low,back,t,.15,vec2f(0.),.72,.26),
                 ashVisibleReturn(low,up,t,.15,vec2f(0.),.72,.26));`;
  await withKaminosGpu(async ctx=>{
    const [a,b,c]=await evalWgslBatch(ctx,{argTypes:['f32'],returnType:'vec3<f32>',
      inputs:[[-.18],[.18],[-.33]],preamble:powderWGSL,body});
    assert.ok(Math.abs(a[0]-b[0])<1e-5,'camera embossed equal inclines in vertical light '+[a[0],b[0]]);
    assert.ok(b[1]-a[1]>.12 && b[2]-a[2]>.22,'opposed directions erased raking contrast');
    assert.ok(c[2]>0 && c[2]<a[2],'residual grains still see a low lamp behind the mean tilt');
  },{wgslSources:[{label:'visible powder',entryPoint:'main',code:powderWGSL+
    '@compute @workgroup_size(1) fn main(){_=ashVisibleReturn(vec3f(1.),vec3f(1.),vec2f(0.),.15,vec2f(0.),.72,.26);}'}]});
});

test('the powder filter resolves an isotropic bed before rubbing and keeps its slopes when pressed',async()=>{
  const {ridgeWGSL}=await import('../ash/powder-response.mjs');
  const body=`
    let slope=ashRidges(vec2f(arg0,-1.78),vec2f(.5,0.),vec2f(0.,.5),vec2f(0.),0.,.9);
    return vec3f(length(slope.xy)*.48,length(slope.xy)*.36,slope.z);`;
  await withKaminosGpu(async ctx=>{
    const rows=await evalWgslBatch(ctx,{argTypes:['f32'],returnType:'vec3<f32>',
      inputs:[[0],[1],[2],[3]],preamble:ridgeWGSL,body});
    assert.ok(rows.every(([loose,pressed,s])=>loose>pressed && pressed>0 && s>0 && s<1),
      'unworked patches have no resolvable structure '+JSON.stringify(rows));
    assert.ok(new Set(rows.map(r=>r[0])).size===rows.length);
  },{wgslSources:[{label:'loose grains',entryPoint:'main',code:ridgeWGSL+
    '@compute @workgroup_size(1) fn main(){_=ashRidges(vec2f(0.),vec2f(1.),vec2f(1.),vec2f(0.),0.,.9);}'}]});
});
