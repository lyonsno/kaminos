# kaminos-test: python
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import serve


class VisitTest(unittest.TestCase):
    def post(self, query, site="same-origin"):
        handler = Mock(path="/api/material-experiments/open?" + query, headers={"Sec-Fetch-Site": site})
        serve.KaminosHandler.do_POST(handler)
        return handler

    def test_external_site_cannot_start_a_study(self):
        attempt = self.post("id=grist&key=old&visit=1", "cross-site")
        attempt.send_json.assert_called_once()
        self.assertEqual(attempt.send_json.call_args.args[1], 403)
        attempt.send_header.assert_not_called()

    def test_visit_never_opens_an_unselected_revision(self):
        import material_experiment_library as library
        with patch.object(library, "read_catalogue", return_value=[]), patch.object(library, "open_snapshot") as resolve:
            for query in ("id=grist&visit=1", "id=grist&key=&visit=1", "id=grist&key=a&key=b&visit=1"):
                attempt = self.post(query)
                self.assertEqual(attempt.send_error.call_args.args[0], 409)
                attempt.send_header.assert_not_called()
            resolve.assert_not_called()
            resolve.side_effect = library.LibraryError("Saved snapshot unavailable")
            missing = self.post("id=grist&key=old&visit=1")
            missing.send_header.assert_not_called()
            self.assertEqual(missing.send_error.call_args.args[0], 409)
            resolve.side_effect = None
            target = "http://127.0.0.1:8634/?workspace=workbench&experiment=neumip"
            resolve.return_value = {"url": target}
            ok = self.post("id=grist&key=old&visit=1&url=https://example.invalid")
            resolve.assert_called_with([], "grist", "old")
            ok.send_response.assert_called_once_with(303)
            ok.send_header.assert_any_call("Location", target)
            ok.end_headers.assert_called_once()
