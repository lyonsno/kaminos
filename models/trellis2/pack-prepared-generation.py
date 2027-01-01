"""Model-free prepared-image/profile package using identical retained weights."""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import traceback
import time
import numpy as np
from PIL import Image
from source_attestation import git_source_identity
from checkpoint_profiles import require_texture_checkpoint

p=argparse.ArgumentParser(description=__doc__)
for name in ['repo-root','base','out']:p.add_argument('--'+name,type=Path,required=True)
image_source=p.add_mutually_exclusive_group(required=True)
image_source.add_argument('--foreground',type=Path,help='explicit previously prepared foreground receipt directory')
image_source.add_argument('--image',type=Path,help='ordinary image; source preparation runs before packaging')
p.add_argument('--expected-image-sha256')
p.add_argument('--preprocess-source-root',type=Path)
p.add_argument('--expected-preprocess-source-commit')
p.add_argument('--expected-commit',required=True)
p.add_argument('--pipeline-type',choices=['512','1024_cascade'],required=True)
p.add_argument('--steps',type=int,required=True)
p.add_argument('--seed',type=int,help='explicit unsigned32 sampler seed; omitted preserves the checkpoint base seed')
a=p.parse_args();out=a.out.resolve();out.mkdir(parents=True,exist_ok=True)
report={'schema':'trellis2.prepared-generation-package.v0','status':'running','phase':'source-admission','modelCalls':0,'command':sys.argv}
def sha(data):return hashlib.sha256(data).hexdigest()
def file_sha(file):
    d=hashlib.sha256()
    with file.open('rb') as stream:
        for b in iter(lambda:stream.read(1024*1024),b''):d.update(b)
    return d.hexdigest()
def persist():(out/'package-report.json').write_text(json.dumps(report,indent=2)+'\n')
manifest_path=out/'manifest.json'
def atomic_text(path,text):
    pending=path.with_name(path.name+'.pending-'+str(os.getpid()))
    pending.write_text(text)
    os.replace(pending,path)
def block_current_attempt(status):
    # Keep old artifacts as an explicit previous package, never current admission.
    state={'schema':'trellis2.generation-inputs.v0','status':status,'modelCalls':0,
        'packageReport':'package-report.json','requestedPipelineType':a.pipeline_type,'requestedSteps':a.steps}
    if 'previousManifest' in report:state['previousManifest']=report['previousManifest']
    atomic_text(manifest_path,json.dumps(state,indent=2)+'\n')
persist()
try:
    if manifest_path.exists():
        previous_bytes=manifest_path.read_bytes();previous=json.loads(previous_bytes)
        if previous.get('status')=='succeeded':
            digest=sha(previous_bytes);name='previous-manifest-'+digest+'.json';prior=out/name
            if prior.exists() and file_sha(prior)!=digest:raise ValueError('previous package identity collision')
            if not prior.exists():prior.write_bytes(previous_bytes)
            report['previousManifest']={'file':name,'sha256':digest,'byteLength':len(previous_bytes),
                'reuse':'explicit prior-manifest selection required; not the current attempt'}
        elif previous.get('previousManifest'):
            report['previousManifest']=previous['previousManifest']
    block_current_attempt('running');persist()
    root=a.repo_root.resolve();base=a.base.resolve();foreground=a.foreground.resolve() if a.foreground else out/'foreground'
    source_identity=git_source_identity(root);commit=source_identity['commit'];dirty=source_identity['dirty']
    if commit!=a.expected_commit or dirty:raise ValueError('exact clean package producer required')
    if Path(__file__).resolve()!=root/'models/trellis2/pack-prepared-generation.py':raise ValueError('effective packager root differs from requested source')
    if a.steps<1:raise ValueError('positive explicit sampler steps required')
    if a.seed is not None and not 0<=a.seed<=0xffffffff:raise ValueError('unsigned32 sampler seed required')
    report['producer']={'root':str(root),**source_identity,'scriptSha256':file_sha(Path(__file__))}
    base_bytes=(base/'manifest.json').read_bytes();original=json.loads(base_bytes)
    if original.get('schema')!='trellis2.generation-inputs.v0' or original.get('status')!='succeeded' or original.get('modelCalls')!=0:
        raise ValueError('complete model-free retained checkpoint base required')
    require_texture_checkpoint(original,a.pipeline_type)
    if a.image:
        report['phase']='automatic-foreground-preparation';persist()
        if not a.expected_image_sha256 or not a.preprocess_source_root or not a.expected_preprocess_source_commit:
            raise ValueError('ordinary image requires exact image hash and explicit preprocessing source identity')
        foreground.mkdir(parents=True,exist_ok=True)
        command=[sys.executable,'-B',str(root/'models/trellis2/prepare-foreground.py'),
            '--source-root',str(a.preprocess_source_root.resolve()),'--expected-source-commit',a.expected_preprocess_source_commit,
            '--image',str(a.image.resolve()),'--expected-image-sha256',a.expected_image_sha256,'--out',str(foreground)]
        report['imagePreparation']={'status':'running','command':command,'route':'actual source helper / explicit CPU foreground',
            'reportPath':str(foreground/'report.json'),'stdout':str(foreground/'stdout.log'),'stderr':str(foreground/'stderr.log')};persist()
        started=time.perf_counter()
        with (foreground/'stdout.log').open('wb') as stdout,(foreground/'stderr.log').open('wb') as stderr:
            child=subprocess.Popen(command,cwd=root,stdout=stdout,stderr=stderr)
            _,status,usage=os.wait4(child.pid,0);child.returncode=os.waitstatus_to_exitcode(status)
        rss=usage.ru_maxrss if sys.platform=='darwin' else usage.ru_maxrss*1024 if sys.platform.startswith('linux') else None
        report['imagePreparation'].update(exitCode=child.returncode,pid=child.pid,elapsedSeconds=time.perf_counter()-started,
            peakChildRssBytes=rss,rssUnit='bytes' if rss is not None else 'unavailable',
            memoryMeaning='OS maximum child resident set; not unified physical footprint')
        prep_raw=(foreground/'report.json').read_bytes();prep_result=json.loads(prep_raw)
        report['imagePreparation'].update(status=prep_result.get('status'),reportSha256=sha(prep_raw),
            effectiveRoute=prep_result.get('effectiveRoute'),backgroundModelCalls=prep_result.get('modelCalls'))
        persist()
        if child.returncode or prep_result.get('status')!='succeeded':
            raise ValueError('automatic foreground preparation failed: '+prep_result.get('error',{}).get('message',str(child.returncode)))
    report['phase']='foreground-admission';persist()
    prep_bytes=(foreground/'report.json').read_bytes();prep=json.loads(prep_bytes)
    if prep.get('status')!='succeeded' or prep['preparation'].get('fallback') or prep['preparation']['foreground_pixels']<1:
        raise ValueError('successful real foreground preparation required; raw fallback is not admitted')
    image_row=prep['files']['prepared-shoe.png'];image_path=Path(image_row['path']).resolve()
    if not image_path.is_relative_to(foreground) or file_sha(image_path)!=image_row['sha256'] or image_path.stat().st_size!=image_row['byteLength']:
        raise ValueError('complete unchanged prepared image required')
    m=copy.deepcopy(original);m['pipelineType']=a.pipeline_type;m['meshResolution']=512 if a.pipeline_type=='512' else 1024;m['samplingSteps']=a.steps
    if a.seed is not None:m['seed']=a.seed
    m['producer']=report['producer'];m['basePackage']={'path':str(base/'manifest.json'),'sha256':sha(base_bytes),'producer':original['producer']}
    if a.pipeline_type=='512':
        m['models'].pop('highResolutionShape',None)
        for role in ['shapeDecoder','textureDecoder']:m['models'][role]['config']['resolution']=32
    for role in ['sparseFlow','lowResolutionShape','highResolutionShape','textureFlow']:
        if role in m['models']:m['models'][role]['config']['steps']=a.steps
    original_image=original.get('image')
    image_tensor=original_image['pixelTensor'] if original_image else 'image.pixels'
    needed={image_tensor} if original_image else set()
    needed.update(m['dino']['prefix'].values())
    for layer in m['dino']['layers']:needed.update(layer.values())
    for model in m['models'].values():
        needed.update(model['tensors'].values())
        for key in ['phases','siluTable']:
            if key in model:needed.add(model[key])
    report['phase']='checkpoint-byte-reuse';persist()
    m['tensors']={k:v for k,v in m['tensors'].items() if k in needed}
    linked=0;linked_bytes=0
    for key,row in m['tensors'].items():
        if key==image_tensor:continue
        storage=row.get('storage') if 'storage' in row else row
        if not isinstance(storage,dict):raise ValueError('identified retained checkpoint storage required')
        if 'storage' in row and (storage.get('encoding') not in ['bf16-le','f16-le'] or
                storage.get('byteLength')!=row['byteLength']//2 or row['byteLength']%2 or
                not isinstance(storage.get('sha256'),str) or len(storage['sha256'])!=64 or
                any(c not in '0123456789abcdef' for c in storage['sha256'])):
            raise ValueError('identified complete compact checkpoint storage required')
        file=storage.get('file')
        if not isinstance(file,str) or not file or file in ['.','..'] or Path(file).name!=file:
            raise ValueError('safe retained tensor name required')
        source=base/file;target=out/file
        if source.stat().st_size!=storage['byteLength']:raise ValueError('partial retained checkpoint '+key)
        if not target.exists():os.link(source,target)
        if not os.path.samefile(source,target):raise ValueError('checkpoint file is not the exact retained inode '+key)
        linked+=1;linked_bytes+=storage['byteLength']
    report['phase']='prepared-DINO-pixels';persist()
    with Image.open(image_path) as image:
        rgb=image.convert('RGB');source_size=list(rgb.size)
        resized=rgb.resize((512,512),Image.Resampling.LANCZOS)
        pixels=np.asarray(resized,dtype=np.float32)/np.float32(255)
    # The actual MLX DINO extractor scales pixels in F32, uses NumPy's
    # decimal F64 ImageNet statistics, and only then emits its F32 tensor.
    # Promoting already rounded legacy metadata cannot recover those values.
    mean=np.asarray([0.485,0.456,0.406],dtype=np.float64);std=np.asarray([0.229,0.224,0.225],dtype=np.float64)
    if original_image and not (np.array_equal(np.asarray(original_image['mean'],dtype=np.float32),mean.astype(np.float32)) and
            np.array_equal(np.asarray(original_image['std'],dtype=np.float32),std.astype(np.float32))):
        raise ValueError('checkpoint base normalization differs from the observed MLX DINO ImageNet statistics')
    values=np.ascontiguousarray(((pixels-mean)/std)[None],dtype='<f4')
    if values.shape!=(1,512,512,3) or not np.isfinite(values).all():raise ValueError('complete finite normalized prepared pixels required')
    # Content-addressed pixels keep an explicit previous package replayable.
    pixel_data=values.tobytes();pixel_file=out/('prepared-pixels-'+sha(pixel_data)+'.f32')
    if pixel_file.exists() and file_sha(pixel_file)!=sha(pixel_data):raise ValueError('prepared pixel identity collision')
    if not pixel_file.exists():pixel_file.write_bytes(pixel_data)
    m['tensors'][image_tensor]={'file':pixel_file.name,'shape':list(values.shape),'dtype':'float32','byteLength':values.nbytes,'sha256':file_sha(pixel_file)}
    m['image']={'sourcePath':str(image_path),'sourceFileSha256':image_row['sha256'],'sourceByteLength':image_row['byteLength'],
        'sourceRgbSize':source_size,'resize':{'size':[512,512],'filter':'PIL.Image.LANCZOS','operationApplied':True},
        'scale':'float32(pixel)/255.0','mean':mean.tolist(),'std':std.tolist(),'layout':'NHWC','dtype':'float32',
        'normalization':'source F32 pixel scaling / decimal F64 statistics / final F32 tensor',
        'pixelValuesShape':list(values.shape),'pixelValuesSha256':m['tensors'][image_tensor]['sha256'],'pixelValuesByteLength':values.nbytes,
        'pixelTensor':image_tensor,'preparation':{'reportPath':str(foreground/'report.json'),'reportSha256':sha(prep_bytes),
            'route':prep['effectiveRoute'],'modelCalls':prep['modelCalls'],'provenance':prep['preparation']},
        'handoff':'foreground-prepared normalized pixels; no retained conditioning or learned fields'}
    if a.pipeline_type=='1024_cascade':
        # Both resolutions come from the same full prepared RGB crop. Never
        # upsample the 512 encoder input to stand in for the 1024 source input.
        high_pixels=np.asarray(rgb.resize((1024,1024),Image.Resampling.LANCZOS),dtype=np.float32)/np.float32(255)
        high_values=np.ascontiguousarray(((high_pixels-mean)/std)[None],dtype='<f4')
        high_data=high_values.tobytes();high_digest=sha(high_data)
        high_file=out/('prepared-pixels-'+high_digest+'.f32')
        if high_file.exists() and file_sha(high_file)!=high_digest:raise ValueError('prepared high-resolution pixel identity collision')
        if not high_file.exists():high_file.write_bytes(high_data)
        high_key='image.highResolutionPixels'
        m['tensors'][high_key]={'file':high_file.name,'shape':[1,1024,1024,3],'dtype':'float32',
            'byteLength':len(high_data),'sha256':high_digest}
        m['image']['highResolution']={'pixelTensor':high_key,'pixelValuesShape':[1,1024,1024,3],
            'pixelValuesSha256':high_digest,'pixelValuesByteLength':len(high_data),
            'resize':{'size':[1024,1024],'filter':'PIL.Image.LANCZOS','operationApplied':True},
            'sourceFileSha256':image_row['sha256']}
    m['comparison']='explicit foreground-prepared source preview; changed input/settings, browser noise not matched MLX RNG'
    m['status']='succeeded';m['phase']=None
    manifest=json.dumps(m,indent=2)+'\n';atomic_text(manifest_path,manifest)
    report.update(status='succeeded',phase=None,manifestSha256=sha(manifest.encode()),pipelineType=a.pipeline_type,
        meshResolution=m['meshResolution'],samplingSteps=a.steps,textureSize=1024,
        checkpointFilesLinked=linked,checkpointBytesLinked=linked_bytes,pixelTensor=m['tensors'][image_tensor],foregroundModelCalls=prep['modelCalls'])
except Exception as error:
    report.update(status='failed',error={'message':str(error),'traceback':traceback.format_exc()})
finally:
    if report['status']!='succeeded':block_current_attempt('failed')
    persist()
print(json.dumps({k:report.get(k) for k in ['status','phase','pipelineType','meshResolution','samplingSteps','checkpointFilesLinked','manifestSha256','error']}))
sys.exit(0 if report['status']=='succeeded' else 1)
