# kaminos-test: python
import io,sys,unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock,patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import serve
class MeasuredRead(unittest.TestCase):
 def test_bsdf_is_exact_binary_and_keeps_path_boundary(self):
  with TemporaryDirectory() as tmp,patch.dict(serve.BROWSE_ROOTS,{'image-inbox':Path(tmp)}):
   # Non-UTF8 bytes expose accidental JSON/text transport.
   body=b'tensor_file\0\x01\0\xff\x80\0';Path(tmp,'sample.bsdf').write_bytes(body)
   def read(name):
    h=serve.KaminosHandler.__new__(serve.KaminosHandler);h.wfile=io.BytesIO();h.headers={};h.send_response=Mock();h.send_header=Mock();h.end_headers=Mock();h.refuse_sf3d_source=lambda _:False
    h.handle_read({'root':['image-inbox'],'path':[name]});return h
   h=read('sample.bsdf');h.send_response.assert_called_once_with(200);self.assertEqual(h.wfile.getvalue(),body);self.assertIn(('Content-Type','application/octet-stream'),[x.args for x in h.send_header.call_args_list])
   read('../sample.bsdf').send_response.assert_called_once_with(403)
if __name__=='__main__':unittest.main()
