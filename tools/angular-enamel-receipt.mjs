import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// A sibling failure path remains usable when output setup itself fails.
export async function runReported(report,out,name,failure,work){
  const destination=path.join(out,name);
  failure??=out+'.failure-'+randomUUID()+'.json';
  let claimed=false;
  async function save(){
    const tmp=destination+'.'+randomUUID();
    await fs.writeFile(tmp,JSON.stringify(report,null,2),{flag:'wx'});
    await fs.rename(tmp,destination);
  }
  try{
    report.phase='claim output';
    await fs.mkdir(out,{recursive:true});
    await fs.writeFile(destination,JSON.stringify(report),{flag:'wx'});claimed=true;
    report.phase='admission';await work(save);
    try{await save();}catch(error){report.phase='publish report';throw error;}
  }catch(error){
    report.error=String(error.stack??error);
    if(claimed && report.phase!=='publish report'){
      try{await save();}catch(e){report.publicationError=String(e);}
    }
    await fs.mkdir(path.dirname(failure),{recursive:true});
    await fs.writeFile(failure,JSON.stringify(report,null,2),{flag:'wx'});throw error;
  }
}
