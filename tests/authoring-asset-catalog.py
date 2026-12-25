# kaminos-test: python
import hashlib,http.client,json,sys,tempfile,threading,unittest
from unittest.mock import patch
from pathlib import Path
from http.server import ThreadingHTTPServer
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import serve
from server import authoring_asset_catalog as catalog

class VisibilityHolds(unittest.TestCase):
 def test_source_and_identical_content_aliases_stay_listed_but_held(self):
  with tempfile.TemporaryDirectory() as temporary:
   root=Path(temporary);assets=root/'assets';assets.mkdir()
   for name,data in [('known.png',b'held'),('copy.png',b'held'),('ordinary.png',b'fine')]: (assets/name).write_bytes(data)
   source='/api/read?root=trellis2mlx&path=known.png'
   manifest=root/'holds.json';manifest.write_text(json.dumps({'schema':'kaminos.asset-visibility-holds.v1','holds':[{'id':'observed','kind':'image','label':'Lirm study · clay normal','basis':'visual-triage','sources':[source],'sha256':hashlib.sha256(b'held').hexdigest(),'size':4}]}))
   with patch.object(catalog,'HOLDS_PATH',manifest,create=True):
    def read():return catalog.read_catalog('trellis2mlx',roots={'trellis2mlx':assets},image_entries=lambda:[],origins=lambda _:None,output_resolver=lambda _:None,label=lambda x:x)
    entries={e['name']:e for e in read()['entries']}
    self.assertEqual(len(entries),3)
    for name in ['known.png','copy.png']:
     self.assertEqual(entries[name].get('visibility',{}).get('status'),'withheld',name)
     self.assertEqual(entries[name]['label'],'Lirm study · clay normal')
    self.assertNotIn('visibility',entries['ordinary.png'])
    self.assertEqual(entries['known.png']['source'],source)
    self.assertEqual((assets/'known.png').read_bytes(),b'held')
    (assets/'copy.png').write_bytes(b'fine')
    self.assertNotIn('visibility',next(e for e in read()['entries'] if e['name']=='copy.png'),'changed alias bytes must invalidate the digest cache')
    manifest.write_text('{broken')
    with self.assertRaises(ValueError):read()

class Catalog(unittest.TestCase):
 def test_completed_generator_assets_replace_queue_folders_and_preserve_authorized_source(self):
  with tempfile.TemporaryDirectory() as temporary:
   root=Path(temporary);queue=root/'queue';queue.mkdir();old=serve.BROWSE_ROOTS['greenroom'];serve.BROWSE_ROOTS['greenroom']=queue
   for folder in ['bumps','cache','cancelled','events','gc','done']: (queue/folder).mkdir()
   def job(id,kind,files,status='done'):
    directory=queue/'done'/id;directory.mkdir();output=queue/'outputs'/id;output.mkdir(parents=True)
    for name in files:(output/name).parent.mkdir(parents=True,exist_ok=True);(output/name).write_bytes(b'artifact')
    receipt={'job_id':id,'job_type':kind,'status':status,'exit_code':0,'output_dir':str(output),'input_name':'Kiln study.png'}
    (directory/'receipt.json').write_text(json.dumps(receipt));(output/'metadata.json').write_text(json.dumps({'job_id':id,'name':'Kiln study','output_files':list(files)}));return output
   image=job('image','mflux_flux2_edit',['output.png','output.metadata.json']);mesh=job('mesh','trellis2mlx',['asset.glb','report.json']);job('diagnostics','command',['witness.png']);job('failed','mflux_flux2_edit',['partial.png'],'failed')
   (mesh/'metadata.json').write_text(json.dumps({'job_id':'mesh','output_files':['asset.glb','missing.glb','../outside.png']}))
   server=ThreadingHTTPServer(('127.0.0.1',0),serve.KaminosHandler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
   try:
    conn=http.client.HTTPConnection(*server.server_address);conn.request('GET','/api/authoring-assets?collection=greenroom');response=conn.getresponse();payload=response.read();conn.close();self.assertEqual(response.status,200,payload.decode());body=json.loads(payload)
    self.assertEqual(body['schema'],'kaminos.authoring-assets.v1');self.assertEqual(body['collection'],'greenroom');self.assertEqual({e['name']for e in body['entries']},{'output.png','asset.glb'});self.assertTrue(all(e['kind']in ['image','mesh']for e in body['entries']));self.assertTrue(all(e['source'].startswith('/api/job-output?')for e in body['entries']));self.assertTrue(body['warnings'])
    entry=next(e for e in body['entries']if e['name']=='output.png');self.assertIn('Kiln',entry['label']);conn=http.client.HTTPConnection(*server.server_address);conn.request('GET',entry['source']);r=conn.getresponse();self.assertEqual(r.status,200);self.assertEqual(r.read(),b'artifact');conn.close()
   finally:server.shutdown();server.server_close();thread.join();serve.BROWSE_ROOTS['greenroom']=old

class MalformedRecords(unittest.TestCase):
 def test_bad_record_shapes_do_not_hide_the_healthy_asset(self):
  old=serve.BROWSE_ROOTS['greenroom']
  try:
   for surface in ['receipt','metadata']:
    for bad in [None,[], 'invalid-object']:
     with self.subTest(surface=surface,bad=bad),tempfile.TemporaryDirectory() as temporary:
      queue=Path(temporary);serve.BROWSE_ROOTS['greenroom']=queue
      for id in ['healthy','bad']:
       folder=queue/'done'/id;folder.mkdir(parents=True);output=queue/'outputs'/id;output.mkdir(parents=True);(output/'mesh.glb').write_bytes(b'mesh')
       receipt={'job_id':id,'job_type':'trellis2mlx','status':'done','exit_code':0,'output_dir':str(output)};metadata={'job_id':id,'output_files':['mesh.glb']}
       (folder/'receipt.json').write_text(json.dumps(bad if id=='bad'and surface=='receipt'else receipt));(output/'metadata.json').write_text(json.dumps(bad if id=='bad'and surface=='metadata'else metadata))
      result=serve.authoring_asset_catalog('greenroom');self.assertEqual(len(result['entries']),1);self.assertEqual(result['entries'][0]['jobId'],'healthy');self.assertEqual(len(result['warnings']),1)
  finally:serve.BROWSE_ROOTS['greenroom']=old

class SurfaceAssets(unittest.TestCase):
 def test_native_bundle_is_visible_with_name_and_preview(self):
  from server.authoring_asset_catalog import read_catalog
  with tempfile.TemporaryDirectory() as temporary:
   root=Path(temporary);bundle=root/'room';bundle.mkdir()
   (bundle/'room.surface.json').write_text(json.dumps({'schema':'kaminos.surface-fields-asset.v1','name':'Two-brazier corridor','base':'factor-2/','preview':'preview.png'}))
   (bundle/'preview.png').write_bytes(b'preview')
   result=read_catalog('generated-meshes',roots={'generated-meshes':root},image_entries=lambda:[],origins=lambda _:None,output_resolver=lambda _:None,label=lambda x:x)
   entries=[e for e in result['entries'] if e['kind']=='surface']
   self.assertEqual(len(entries),1,'native surface bundle must appear as a reusable asset');self.assertEqual(entries[0]['label'],'Two-brazier corridor');self.assertIn('preview.png',entries[0]['preview'])


class WarmCatalog(unittest.TestCase):
 def test_unchanged_metadata_is_read_once_and_changed_or_broken_metadata_is_not_reused(self):
  with tempfile.TemporaryDirectory() as temporary:
   root=Path(temporary).resolve();job=root/'done'/'observed';job.mkdir(parents=True);output=root/'outputs';output.mkdir();(output/'mesh.glb').write_bytes(b'mesh')
   receipt=job/'receipt.json';receipt.write_text(json.dumps({'job_id':'observed','job_type':'trellis2mlx','status':'done','exit_code':0,'output_dir':str(output)}));metadata=output/'metadata.json';metadata.write_text(json.dumps({'job_id':'observed','name':'First','output_files':['mesh.glb']}))
   reads=[];original=Path.read_text
   def counted(path,*args,**kwargs):
    if path in (receipt,metadata):reads.append(path)
    return original(path,*args,**kwargs)
   def read():return catalog.read_catalog('greenroom',roots={'greenroom':root},image_entries=lambda:[],origins=lambda _:None,output_resolver=lambda _:output,label=lambda x:x)
   with patch.object(Path,'read_text',counted):
    self.assertEqual(read()['entries'][0]['label'],'First · mesh.glb');self.assertEqual(read()['entries'][0]['label'],'First · mesh.glb');self.assertEqual(reads.count(metadata),1,'warm browsing must reuse unchanged parsed metadata')
    metadata.write_text(json.dumps({'job_id':'observed','name':'Second','output_files':['mesh.glb']}));self.assertEqual(read()['entries'][0]['label'],'Second · mesh.glb')
    metadata.write_text('{broken');result=read();self.assertEqual(result['entries'],[]);self.assertEqual(len(result['warnings']),1)

if __name__=='__main__':unittest.main()
