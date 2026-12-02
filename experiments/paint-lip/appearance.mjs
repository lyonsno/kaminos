// Canonical material domains in strip-length units: paint front, underside, oxide.
export const domains = [[0,1,-.47,.47],[0,1,-.47,.47],[-.58,1.54,-.825,.825]];
export const resolution = 512;
export const groups = 2; // eight separable factors, each with a positive and negative activation
export const rowsPerFace = 2*groups + 1;
export const modelRows = domains.length*rowsPerFace;

export const appearanceWGSL = `fn trainedPigment(weights:texture_2d<f32>, q:vec2<f32>, face:i32)->vec3<f32>{
  let origin=select(vec2<f32>(0.,-.47),vec2<f32>(-.58,-.825),face==2);
  let size=select(vec2<f32>(1.,.94),vec2<f32>(2.12,1.65),face==2);
  let grid=clamp((q-origin)/size,vec2<f32>(0.),vec2<f32>(1.))*${resolution-1}.;
  let ij=min(vec2<i32>(grid),vec2<i32>(${resolution-2}));
  let f=grid-vec2<f32>(ij);
  let row=face*${rowsPerFace};
  let head=row+${groups*2};
  var rgb=textureLoad(weights,vec2<i32>(${groups*6},head),0).rgb;
  for(var g=0;g<${groups};g++){
    let u=vec2<i32>(ij.x,row+g);
    let v=vec2<i32>(ij.y,row+${groups}+g);
    let dx=vec2<i32>(1,0);
    let a=mix(textureLoad(weights,u,0),textureLoad(weights,u+dx,0),f.x);
    let b=mix(textureLoad(weights,v,0),textureLoad(weights,v+dx,0),f.y);
    let product=a*b;
    for(var side=0;side<2;side++){
      let h=max(select(product,-product,side==1),vec4<f32>(0.));
      let c=3*(g+side*${groups});
      rgb+=vec3<f32>(dot(h,textureLoad(weights,vec2<i32>(c,head),0)),
                     dot(h,textureLoad(weights,vec2<i32>(c+1,head),0)),
                     dot(h,textureLoad(weights,vec2<i32>(c+2,head),0)));
    }
  }
  return clamp(rgb,vec3<f32>(0.),vec3<f32>(1.));
}`;
