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

    def test_tab_identifies_the_selected_setup_before_starting_a_cold_revision(self):
        from server import material_experiment_library as library
        recipe = {"revision":"b" * 40, "experiment":"enamel-return", "label":"First peel · 0.89", "inputs":{"peak":0.89}}
        entry, = library.catalogue({"entries":[{"id":"blue", "title":"<script>untrusted</script>",
                                               "snapshots":[recipe, dict(recipe, label="Other", inputs={"peak":0.95})]}]})
        key = entry["snapshots"][0]["key"]
        with patch.object(library, "read_catalogue", return_value=[entry]), patch.object(library, "open_snapshot") as resolve:
            query = f"id=blue&key={key}&visit=launch"
            warmup = self.post(query)
            resolve.assert_not_called()
            warmup.send_response.assert_called_once_with(200)
            html = warmup.wfile.write.call_args.args[0].decode()
            self.assertIn("First peel · 0.89", html)
            self.assertNotIn("Other", html)
            self.assertNotIn("<script>untrusted", html)
            self.assertIn(key, html)
            self.assertIn("visit=1", html)
            self.assertNotIn("peak", html)
            for invalid in ("id=blue&visit=launch", "id=blue&key=stale&visit=launch", query + "&id=second"):
                rejected = self.post(invalid)
                self.assertEqual(rejected.send_error.call_args.args[0], 409)
            self.post(query, "cross-site").send_json.assert_called_once()
            resolve.assert_not_called()

    def test_ambiguous_json_and_tab_requests_never_pick_the_first_value(self):
        from server import material_experiment_library as library
        with patch.object(library, "read_catalogue", return_value=[]), patch.object(library, "open_snapshot", return_value={"url": "http://127.0.0.1:8634/"}) as resolve:
            for query in ("id=a&id=b&key=x&visit=1", "id=a&key=x&key=y", "id=a&key=x&visit=1&visit=0",
                          "id=a&visit=unexpected", "id=a&key=", "id=&key=x", "key=x"):
                with self.subTest(query=query):
                    resolve.reset_mock()
                    reply = self.post(query)
                    resolve.assert_not_called()
                    self.assertTrue(reply.send_error.called or reply.send_json.called)
                    send = reply.send_error if reply.send_error.called else reply.send_json
                    self.assertIn(409, send.call_args.args)
                    reply.send_header.assert_not_called()

    def test_visit_never_opens_an_unselected_revision(self):
        from server import material_experiment_library as library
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


if __name__ == "__main__":
    unittest.main()
