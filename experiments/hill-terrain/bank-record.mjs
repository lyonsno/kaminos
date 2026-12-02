// Bind the material, joints, runoff and native solver together. Render-only
// changes can reuse a bake when its complete simulation source still matches.
export async function bankSourceDigest(root){
 const modules=new Map();
 async function visit(url){
  if(modules.has(url.href))return;
  const response=await fetch(url);
  if(!response.ok)throw Error('Cannot verify formation module '+url.pathname);
  const code=await response.text();modules.set(url.href,code);
  for(const m of code.matchAll(/from\s*['"](\.\.?\/[^'"]+)['"]/g))await visit(new URL(m[1],url));
 }
 await visit(root);
 const entries=Array.from(modules,([key,code])=>[new URL(key).pathname.split('/experiments/').at(-1),code]).sort(([a],[b])=>a<b?-1:a>b?1:0);
 const bits=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(entries)));
 return Array.from(new Uint8Array(bits),b=>b.toString(16).padStart(2,'0')).join('');
}
