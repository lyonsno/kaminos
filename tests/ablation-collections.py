# kaminos-test: python
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import training_workspace as train


class CollectionsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        settings = patch.dict(os.environ, KAMINOS_TRAIN_LIBRARY=directory.name)
        settings.start()
        self.addCleanup(settings.stop)

    def test_annotations_preserve_observations_and_keep_conversations_in_one_split(self):
        self.assertTrue(callable(getattr(train, 'ablation_store', None)), 'Train needs a local ablation collection store')
        store = train.ablation_store()
        cid, conv = str(uuid4()), str(uuid4())
        store.change(dict(action='create', collection=cid, name='Unsolicited summaries', description='Ends with a recap.'))
        capture = dict(conversation=conv, turn=0, observedAt='2026-12-11T10:00:00Z',
                       model=dict(name='Qwen3.5-9B', manifestSha256='a'*64, backend='webgpu', source={'baseRole':'qwen','sourceRevision':'observed-revision'}, delta=None),
                       messages=[dict(role='system',content=''),dict(role='user',content='hello')],
                       inputIds=[1,8], replyIds=[7], reply='yes', finishReason='eos',stopTokenId=9,
                       sampling=dict(temperature=0), maxNewTokens=12)
        request=dict(action='save',collection=cid, capture=capture, label='present', split='discovery',note='a recap')
        with self.assertRaisesRegex(ValueError,'base package'):
            store.change(dict(request,capture=dict(capture,model=dict(capture['model'],source={}))))
        store.change(request)
        store.change(request)
        restored=train.ablation_store().collection(cid)
        self.assertEqual(len(restored['examples']),1)
        self.assertEqual(restored['examples'][0]['capture'],capture)
        with self.assertRaises(ValueError):
            store.change(dict(request,capture=dict(capture, inputIds=[42])))
        with self.assertRaises(ValueError):
            store.change(dict(request,capture=dict(capture, turn=1, messages=capture['messages']+[
                dict(role='assistant',content='yes'),dict(role='user',content='again')]),split='held-out'))
        with self.assertRaises(ValueError):
            store.change(dict(request,capture=dict(capture,conversation=str(uuid4()),model=dict(capture['model'],manifestSha256='b'*64))))
        with self.assertRaises(ValueError):
            store.change(dict(request,capture=dict(capture,finishReason='error')))
        store.change(dict(action='annotate',collection=cid,conversation=conv,turn=0,label='absent',note='correction',split='held-out'))
        example=store.collection(cid)['examples'][0]
        self.assertEqual((example['label'],example['split'],example['capture']),('absent','held-out',capture))

if __name__=='__main__':
    unittest.main()
