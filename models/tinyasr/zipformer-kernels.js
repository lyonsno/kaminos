// Model-owned WGSL for the TinyASR Zipformer encoder port. Arithmetic and
// storage are F32. Sequence activations are [T, C] rows addressed by element
// offsets; the convolutional front end is [C, H, W] with H = time. Every size
// is a uniform, so one compiled graph serves any utterance length up to its
// buffer capacity. Matrix products use the inference kit's tiled GEMM; these
// are the rest.

const index1d = 'let i=gid.x+gid.y*grid.x*256u;';
const params = fields => `struct P{${fields.map(f => `${f}:u32`).join(',')}};
@group(0) @binding(0) var<uniform> p:P;`;
const ro = (binding, name) => `@group(0) @binding(${binding}) var<storage,read> ${name}:array<f32>;`;
const rw = (binding, name) => `@group(0) @binding(${binding}) var<storage,read_write> ${name}:array<f32>;`;
const entry = body => `@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid:vec3<u32>, @builtin(num_workgroups) grid:vec3<u32>){${index1d}${body}}`;

// Zipformer's activations: log(1 + exp(x - s)) - 0.08 x - c, written so the
// exponential cannot overflow.
const swoosh = (shift, constant) => `max(value-${shift},0.0)+log(1.0+exp(-abs(value-${shift})))-0.08*value-${constant}`;
export const SWOOSH_L = Object.freeze({ expression: swoosh('4.0', '0.035') });
export const SWOOSH_R = Object.freeze({ expression: swoosh('1.0', '0.313261687') });
const swooshRFn = `fn swoosh_r(value:f32)->f32{return ${SWOOSH_R.expression};}`;
// Metal's tanh returns NaN for large arguments and exp overflows to infinity. Past these bounds both gates
// have already saturated in F32, so clamping changes no result.
const gateFns = `fn gate_tanh(v:f32)->f32{return tanh(clamp(v,-15.0,15.0));}
fn gate_sigmoid(v:f32)->f32{return 1.0/(1.0+exp(-clamp(v,-30.0,30.0)));}`;

// Uniform words per kernel (u32).
export const KERNEL_PARAMS = Object.freeze({
  conv2d: ['cin', 'h', 'w', 'cout', 'ho', 'wo', 'kh', 'kw', 'sh', 'sw', 'ph', 'pw', 'x_off', 'y_off', 'act', 'z0'],
  depthwise2d: ['c', 'h', 'w', 'k', 'pad', 'x_off', 'y_off', 'z0'],
  permuteRows: ['c', 'h', 'w', 'x_off', 'y_off', 'z0', 'z1', 'z2'],
  copyCols: ['t', 'count', 'valid', 'src_w', 'src_col', 'dst_w', 'dst_col', 'x_off', 'y_off', 'z0', 'z1', 'z2'],
  gateMul: ['t', 'c', 'a_w', 'a_col', 'g_w', 'g_col', 'mode', 'a_off', 'g_off', 'y_off', 'z0', 'z1'],
  depthwise1d: ['t', 'c', 'k', 'kc', 'chunk', 'x_off', 'y_off', 'act'],
  attnWeights: ['t', 'h', 'dq', 'dp', 'in_w', 'x_off', 'pe_off', 'y_off', 'chunk', 'left', 'ds', 'z0'],
  biasNorm: ['t', 'c', 'x_off', 'y_off', 'add', 'z0', 'z1', 'z2'],
  bypass: ['t', 'c', 'x_div', 'o_off', 'x_off', 'y_off', 'z0', 'z1'],
  downsample: ['t', 'c', 'ds', 'td', 'x_off', 'y_off', 'z0', 'z1'],
  tdtSearch: ['t', 'j', 'd', 'h', 'allowed', 'ctx', 'group', 'ndur', 'max_run', 'blank', 'enc_off', 'emb', 'conv', 'wih', 'whh',
    'lb', 'lp', 'wq', 'bq', 'wo', 'bo', 'wd', 'bd', 'max_steps'],
});

// Direct 2-D convolution over [Cin, H, W] with separate strides and pads.
export const CONV2D = `${params(KERNEL_PARAMS.conv2d)}
${ro(1, 'x')}${ro(2, 'wt')}${ro(3, 'bias')}${rw(4, 'y')}
${swooshRFn}
${entry(`let area=p.ho*p.wo;if(i>=p.cout*area){return;}
  let co=i/area;let r=i%area;let oy=r/p.wo;let ox=r%p.wo;
  var acc=bias[co];
  for(var ci=0u;ci<p.cin;ci++){
    for(var ky=0u;ky<p.kh;ky++){let iy=i32(oy*p.sh+ky)-i32(p.ph);if(iy<0||iy>=i32(p.h)){continue;}
      for(var kx=0u;kx<p.kw;kx++){let ix=i32(ox*p.sw+kx)-i32(p.pw);if(ix<0||ix>=i32(p.w)){continue;}
        acc+=x[p.x_off+(ci*p.h+u32(iy))*p.w+u32(ix)]*wt[((co*p.cin+ci)*p.kh+ky)*p.kw+kx];}}}
  if(p.act==1u){acc=swoosh_r(acc);}
  y[p.y_off+i]=acc;`)}`;

// Depthwise k x k convolution over [C, H, W], zero padded, no activation.
export const DEPTHWISE2D = `${params(KERNEL_PARAMS.depthwise2d)}
${ro(1, 'x')}${ro(2, 'wt')}${ro(3, 'bias')}${rw(4, 'y')}
${entry(`let hw=p.h*p.w;if(i>=p.c*hw){return;}
  let c=i/hw;let r=i%hw;let oy=i32(r/p.w);let ox=i32(r%p.w);
  var acc=bias[c];
  for(var ky=0u;ky<p.k;ky++){let iy=oy+i32(ky)-i32(p.pad);if(iy<0||iy>=i32(p.h)){continue;}
    for(var kx=0u;kx<p.k;kx++){let ix=ox+i32(kx)-i32(p.pad);if(ix<0||ix>=i32(p.w)){continue;}
      acc+=x[p.x_off+c*hw+u32(iy)*p.w+u32(ix)]*wt[(c*p.k+ky)*p.k+kx];}}
  y[p.y_off+i]=acc;`)}`;

// [C, H, W] -> rows [H, C*W], the order of torch's transpose(1, 2).reshape.
export const PERMUTE_ROWS = `${params(KERNEL_PARAMS.permuteRows)}
${ro(1, 'x')}${rw(2, 'y')}
${entry(`let cw=p.c*p.w;if(i>=p.h*cw){return;}
  let t=i/cw;let r=i%cw;let c=r/p.w;let f=r%p.w;
  y[p.y_off+i]=x[p.x_off+(c*p.h+t)*p.w+f];`)}`;

// Copies a column range between row layouts; columns at or past `valid` are zero.
export const COPY_COLS = `${params(KERNEL_PARAMS.copyCols)}
${ro(1, 'x')}${rw(2, 'y')}
${entry(`if(i>=p.t*p.count){return;}
  let t=i/p.count;let c=i%p.count;var v=0.0;
  if(c<p.valid){v=x[p.x_off+t*p.src_w+p.src_col+c];}
  y[p.y_off+t*p.dst_w+p.dst_col+c]=v;`)}`;

// y = a * f(g): f is identity (0), tanh (1) or sigmoid (2). a and g are column
// ranges of row layouts and may be the same buffer.
export const GATE_MUL = `${params(KERNEL_PARAMS.gateMul)}
${ro(1, 'a')}${ro(2, 'g')}${rw(3, 'y')}
${gateFns}
${entry(`if(i>=p.t*p.c){return;}
  let t=i/p.c;let c=i%p.c;
  var gate=g[p.g_off+t*p.g_w+p.g_col+c];
  if(p.mode==1u){gate=gate_tanh(gate);}else if(p.mode==2u){gate=gate_sigmoid(gate);}
  y[p.y_off+i]=a[p.a_off+t*p.a_w+p.a_col+c]*gate;`)}`;

// Zipformer's ChunkCausalDepthwiseConv1d over rows [T, C]. The chunkwise
// branch convolves inside each chunk (zero beyond its edges) and is scaled by
// learned edge factors; the causal branch sees only the past. chunk == 0 means
// one chunk spanning the utterance.
export const DEPTHWISE1D = `${params(KERNEL_PARAMS.depthwise1d)}
${ro(1, 'x')}${ro(2, 'wt')}${ro(3, 'bias')}${ro(4, 'wc')}${ro(5, 'bc')}${ro(6, 'edge')}${rw(7, 'y')}
${swooshRFn}
${entry(`if(i>=p.t*p.c){return;}
  let t=i/p.c;let c=i%p.c;let half=i32(p.k/2u);
  var size=p.chunk;if(size==0u||size>p.t){size=p.t;}
  let start=(t/size)*size;let pos=t-start;
  var acc=bias[c];
  for(var k=0u;k<p.k;k++){let tt=i32(t)+i32(k)-half;
    if(tt<i32(start)||tt>=i32(start+size)||tt>=i32(p.t)){continue;}
    acc+=wt[c*p.k+k]*x[p.x_off+u32(tt)*p.c+c];}
  var left=0.0;var right=0.0;
  if(size<p.k){left=edge[c*p.k+pos];right=edge[(p.c+c)*p.k+(p.k-size)+pos];}
  else{if(pos<p.k){left=edge[c*p.k+pos];}
    if(pos+p.k>=size){right=edge[(p.c+c)*p.k+pos-(size-p.k)];}}
  acc=acc*(1.0+left+right);
  var causal=bc[c];
  for(var j=0u;j<p.kc;j++){let tt=i32(t)+i32(j)-half;if(tt<0){continue;}
    causal+=wc[c*p.kc+j]*x[p.x_off+u32(tt)*p.c+c];}
  var v=acc+causal;
  if(p.act==1u){v=swoosh_r(v);}
  y[p.y_off+i]=v;`)}`;

// Relative-position attention weights, one thread per (head, query) row:
// scores q.k + p.pos[(T-1)-i+j], an optional chunk mask, then softmax over j.
// x holds the input projection rows [T, 2*H*dq + H*dp] as (q | k | p); pe holds
// the projected positions [2T-1, H*dp]; y is [H, T, T].
export const ATTN_WEIGHTS = `${params(KERNEL_PARAMS.attnWeights)}
${ro(1, 'x')}${ro(2, 'pe')}${rw(3, 'y')}
${entry(`if(i>=p.h*p.t){return;}
  let h=i/p.t;let q=i%p.t;
  let qb=p.x_off+q*p.in_w+h*p.dq;let pb=p.x_off+q*p.in_w+2u*p.h*p.dq+h*p.dp;
  let yb=p.y_off+i*p.t;var top=-3.0e38;
  for(var j=0u;j<p.t;j++){
    let kb=p.x_off+j*p.in_w+(p.h+h)*p.dq;var s=0.0;
    for(var d=0u;d<p.dq;d++){s+=x[qb+d]*x[kb+d];}
    let eb=p.pe_off+((p.t-1u)-q+j)*p.h*p.dp+h*p.dp;
    for(var e=0u;e<p.dp;e++){s+=x[pb+e]*pe[eb+e];}
    if(p.chunk>0u){let cq=(q*p.ds)/p.chunk;let cj=(j*p.ds)/p.chunk;
      if(cj>cq||cj+p.left<cq){s=-1000.0;}}
    y[yb+j]=s;top=max(top,s);}
  var sum=0.0;
  for(var j=0u;j<p.t;j++){let e=exp(y[yb+j]-top);y[yb+j]=e;sum+=e;}
  let inv=1.0/sum;
  for(var j=0u;j<p.t;j++){y[yb+j]=y[yb+j]*inv;}`)}`;

// BiasNorm over rows: y = x * rms(x - bias)^-1 * exp(log_scale), plus an
// optional per-channel addend (the language embedding after the front end).
export const BIAS_NORM = `${params(KERNEL_PARAMS.biasNorm)}
${ro(1, 'x')}${ro(2, 'bias')}${ro(3, 'log_scale')}${ro(4, 'addend')}${rw(5, 'y')}
${entry(`if(i>=p.t){return;}
  let xb=p.x_off+i*p.c;var ss=0.0;
  for(var c=0u;c<p.c;c++){let d=x[xb+c]-bias[c];ss+=d*d;}
  let scale=inverseSqrt(ss/f32(p.c))*exp(log_scale[0]);
  for(var c=0u;c<p.c;c++){var v=x[xb+c]*scale;if(p.add==1u){v+=addend[c];}y[p.y_off+i*p.c+c]=v;}`)}`;

// y = o + (x[t / x_div] - o) * scale[c]: the layer bypass, and with x_div > 1
// the upsample-and-combine that closes a downsampled stack.
export const BYPASS = `${params(KERNEL_PARAMS.bypass)}
${ro(1, 'o')}${ro(2, 'x')}${ro(3, 'scale')}${rw(4, 'y')}
${entry(`if(i>=p.t*p.c){return;}
  let t=i/p.c;let c=i%p.c;let keep=o[p.o_off+i];
  y[p.y_off+i]=keep+(x[p.x_off+(t/p.x_div)*p.c+c]-keep)*scale[c];`)}`;

// SimpleDownsample: a softmax-weighted sum of ds consecutive rows, repeating
// the last row past the end.
export const DOWNSAMPLE = `${params(KERNEL_PARAMS.downsample)}
${ro(1, 'x')}${ro(2, 'bias')}${rw(3, 'y')}
${entry(`if(i>=p.td*p.c){return;}
  let d=i/p.c;let c=i%p.c;var top=-3.0e38;
  for(var r=0u;r<p.ds;r++){top=max(top,bias[r]);}
  var sum=0.0;var acc=0.0;
  for(var r=0u;r<p.ds;r++){let wgt=exp(bias[r]-top);sum+=wgt;
    acc+=wgt*x[p.x_off+min(d*p.ds+r,p.t-1u)*p.c+c];}
  y[p.y_off+i]=acc/sum;`)}`;

// Greedy token-and-duration search for a whole utterance in one workgroup.
// The search is sequential (each step depends on the last token), so instead
// of a dispatch and a readback per step, 256 threads share every matrix-vector
// product and meet at barriers; thread 0 takes each decision. It follows
// TinyASR's greedy_tdt: a blank advances by the best duration of at least one
// frame; a token by the best duration, and after max_run zero-duration tokens
// in a row by one frame. Durations are their own indices (0, 1, 2, ...).
//
// enc: projected encoder frames [T, J]. dw: packed decoder and joiner weights
// at the uniform's offsets (LSTM biases summed, the LSTM projection scaled by
// its gate, the token head restricted to the allowed rows). ids: the token id
// of each allowed row. work: scratch. res: the result, as u32:
//   [0] tokens, [1] steps, [2] next frame, [3] zero-duration run, [4] last token, [5] overflow,
//   [8..) recent tokens, [16..272) per-thread candidates, then max_steps tokens, then max_steps (frame, token, advance).
export const TDT_RESULT_HEADER = 272;
const advanceDecoder = `{
    let tk=res[4];
    for(var r=tid;r<4u*p.h;r+=256u){
      var acc=dw[p.lb+r];let wi=p.wih+r*p.d;let eb=p.emb+tk*p.d;
      for(var k=0u;k<p.d;k++){acc+=dw[wi+k]*dw[eb+k];}
      let wh=p.whh+r*p.h;
      for(var k=0u;k<p.h;k++){acc+=dw[wh+k]*work[hs+k];}
      work[gates+r]=acc;}
    storageBarrier();
    for(var q=tid;q<p.h;q+=256u){
      let gi=gate_sigmoid(work[gates+q]);let gf=gate_sigmoid(work[gates+p.h+q]);
      let gg=gate_tanh(work[gates+2u*p.h+q]);let go=gate_sigmoid(work[gates+3u*p.h+q]);
      let cell=gf*work[cs+q]+gi*gg;work[cs+q]=cell;work[hs+q]=go*gate_tanh(cell);}
    storageBarrier();
    for(var o=tid;o<p.d;o+=256u){
      let g0=(o/p.group)*p.group;var acc=0.0;
      for(var k=0u;k<p.ctx;k++){let rt=res[8u+k];if(rt==0xffffffffu){continue;}
        for(var c=0u;c<p.group;c++){acc+=dw[p.conv+(o*p.group+c)*p.ctx+k]*dw[p.emb+rt*p.d+g0+c];}}
      acc=max(acc,0.0);
      let lpb=p.lp+o*p.h;
      for(var k=0u;k<p.h;k++){acc+=dw[lpb+k]*work[hs+k];}
      work[dec+o]=acc;}
    storageBarrier();
    for(var q=tid;q<p.j;q+=256u){
      var acc=dw[p.bq+q];let wb=p.wq+q*p.d;
      for(var k=0u;k<p.d;k++){acc+=dw[wb+k]*work[dec+k];}
      work[dproj+q]=acc;}
    storageBarrier();
  }`;
export const TDT_SEARCH = `${params(KERNEL_PARAMS.tdtSearch)}
${ro(1, 'enc')}${ro(2, 'dw')}
@group(0) @binding(3) var<storage,read> ids:array<u32>;
${rw(4, 'work')}
@group(0) @binding(5) var<storage,read_write> res:array<u32>;
${gateFns}
var<workgroup> w_emit:u32;
var<workgroup> w_done:u32;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) tid:u32){
  let joined=0u;let dproj=p.j;let hs=2u*p.j;let cs=hs+p.h;let dec=cs+p.h;let gates=dec+p.d;let cand=gates+4u*p.h;
  let toks=${TDT_RESULT_HEADER}u;let steps=toks+p.max_steps;
  for(var q=tid;q<p.h;q+=256u){work[hs+q]=0.0;work[cs+q]=0.0;}
  if(tid==0u){
    res[0]=0u;res[1]=0u;res[2]=0u;res[3]=0u;res[4]=p.blank;res[5]=0u;
    for(var k=0u;k<p.ctx;k++){res[8u+k]=0xffffffffu;}
    res[8u+p.ctx-1u]=p.blank;
  }
  storageBarrier();
  ${advanceDecoder}
  loop{
    let t=res[2];
    for(var q=tid;q<p.j;q+=256u){work[joined+q]=gate_tanh(enc[p.enc_off+t*p.j+q]+work[dproj+q]);}
    storageBarrier();
    var top=-3.0e38;var row=0xffffffffu;
    for(var n=tid;n<p.allowed;n+=256u){
      var acc=dw[p.bo+n];let wb=p.wo+n*p.j;
      for(var k=0u;k<p.j;k++){acc+=dw[wb+k]*work[joined+k];}
      if(acc>top){top=acc;row=n;}}
    work[cand+tid]=top;res[16u+tid]=row;
    storageBarrier();
    if(tid==0u){
      var best=-3.0e38;var pick=0xffffffffu;
      for(var q=0u;q<256u;q++){let v=work[cand+q];let n=res[16u+q];
        if(n!=0xffffffffu&&(v>best||(v==best&&n<pick))){best=v;pick=n;}}
      let token=ids[pick];
      var first=0u;if(token==p.blank){first=1u;}
      var advance=first;var longest=-3.0e38;
      for(var dd=first;dd<p.ndur;dd++){
        var acc=dw[p.bd+dd];
        for(var k=0u;k<p.j;k++){acc+=dw[p.wd+dd*p.j+k]*work[joined+k];}
        if(acc>longest){longest=acc;advance=dd;}}
      var emit=0u;var run=res[3];
      if(token==p.blank){run=0u;}
      else{
        res[toks+res[0]]=token;res[0]=res[0]+1u;
        for(var k=0u;k+1u<p.ctx;k++){res[8u+k]=res[9u+k];}
        res[8u+p.ctx-1u]=token;res[4]=token;emit=1u;
        if(advance==0u){run=run+1u;}else{run=0u;}
        if(run>=p.max_run){advance=1u;run=0u;}
      }
      res[3]=run;
      let s=res[1];res[steps+3u*s]=t;res[steps+3u*s+1u]=token;res[steps+3u*s+2u]=advance;res[1]=s+1u;
      let next=t+advance;res[2]=next;
      var done=0u;
      if(next>=p.t){done=1u;}
      if(s+1u>=p.max_steps&&done==0u){done=1u;res[5]=1u;}
      w_emit=emit;w_done=done;
    }
    workgroupBarrier();
    storageBarrier();
    if(workgroupUniformLoad(&w_emit)==1u)${advanceDecoder}
    if(workgroupUniformLoad(&w_done)==1u){break;}
  }
}`;

export const SHADERS = Object.freeze({ conv2d: CONV2D, depthwise2d: DEPTHWISE2D, permuteRows: PERMUTE_ROWS, copyCols: COPY_COLS,
  gateMul: GATE_MUL, depthwise1d: DEPTHWISE1D, attnWeights: ATTN_WEIGHTS, biasNorm: BIAS_NORM, bypass: BYPASS, downsample: DOWNSAMPLE,
  tdtSearch: TDT_SEARCH });
