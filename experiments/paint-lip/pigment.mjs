export const pigmentWGSL = `fn lipPigment(q:vec2<f32>, face:i32)->vec3<f32> {
  let u=q.x; let v=q.y;
  if(face==2){
    let yellow=(abs(u-.79)<.014 && abs(v-.05)<.105) || (abs(u-.815)<.039 && abs(v-.139)<.016);
    if(yellow){return vec3<f32>(1.0,.80,.012);}
    let grain=.5+.35*u+.075*cos(15.*v);
    return mix(vec3<f32>(.215,.058,.028),vec3<f32>(.34,.115,.055),grain);
  }
  if(face==1){
    let stripe=abs(u-.18)<.021 || abs(u-.27)<.012;
    return select(vec3<f32>(.02,.30,.26),vec3<f32>(.53,1.0,.80),stripe);
  }
  let white=(abs(u-.47)<.016 && abs(v+.065)<.13) || (abs(u-.52)<.066 && abs(v-.049)<.016);
  if(white){return vec3<f32>(.96,.94,.77);}
  let band=.025*cos(u*25.0)+.025*cos(v*15.0);
  return vec3<f32>(.028,.19,.31)*(0.85+.35*u+band);
}`;
