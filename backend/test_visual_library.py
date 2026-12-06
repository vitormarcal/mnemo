import base64
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from backend import test_audio_library as audio_tests
from backend.visual_library import VisualLibrary

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII="
)
ASSET = "c0902e4d-6d90-4f0b-a544-d6822fbf052d"


class VisualLibraryTests(unittest.TestCase):
    call = audio_tests.AudioLibraryTests.call
    upload = audio_tests.AudioLibraryTests.upload

    def setUp(self):
        audio_tests.AudioLibraryTests.setUp(self)
        self.requests = []
        self.status = 200
        test = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                test.requests.append((self.path, self.headers, body))
                self.send_response(test.status)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"id": ASSET}).encode())

            def do_GET(self):
                test.requests.append((self.path, self.headers, b""))
                self.send_response(test.status)
                self.send_header("Content-Type", "image/png")
                self.end_headers()
                self.wfile.write(PNG)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever)
        self.thread.start()
        self.environment = patch.dict(
            os.environ,
            {
                "VISUAL_LIBRARY_ENABLED": "false",
                "VISUAL_LIBRARY_BASE_URL": f"http://127.0.0.1:{self.server.server_port}",
                "VISUAL_LIBRARY_TOKEN": "test-application-token",
            },
        )
        self.environment.start()

    def tearDown(self):
        self.environment.stop()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        audio_tests.AudioLibraryTests.tearDown(self)

    def test_remote_upload_authenticated_proxy_and_flag_disabled_read(self):
        os.environ["VISUAL_LIBRARY_ENABLED"] = "true"
        image = "data:image/png;base64," + base64.b64encode(PNG).decode()
        track = self.upload(image=image, transcript="A story")
        self.assertEqual(track["image"], "visual-library:" + ASSET)
        path, headers, body = self.requests[0]
        self.assertEqual(path, "/api/assets")
        self.assertEqual(headers["Authorization"], "Bearer test-application-token")
        self.assertIn(b'name="image"', body)
        self.assertIn(PNG, body)
        self.assertIn(b"audio_story", body)
        self.assertIn(track["id"].encode(), body)
        self.assertIn(b"mnemo", body)
        self.assertIn(
            'name="tags"\r\n\r\n["mnemo", "história"]\r\n'.encode(), body
        )
        os.environ["VISUAL_LIBRARY_ENABLED"] = "false"
        content = self.call("audio_library_image", audio_id=track["id"])
        self.assertEqual(base64.b64decode(content["data"]), PNG)
        self.assertEqual(self.requests[-1][0], f"/api/assets/{ASSET}/content")
        self.assertEqual(
            self.requests[-1][1]["Authorization"], "Bearer test-application-token"
        )
        self.call("audio_library_delete", audio_id=track["id"], confirm=True)
        self.assertEqual(len(self.requests), 2)

    def test_disabled_stores_locally_without_remote_calls(self):
        image = "data:image/png;base64," + base64.b64encode(PNG).decode()
        self.assertEqual(self.upload(image=image)["image"], image)
        self.assertEqual(self.requests, [])

    def test_remote_failure_leaves_no_story_and_retry_works(self):
        os.environ["VISUAL_LIBRARY_ENABLED"] = "true"
        image = "data:image/png;base64," + base64.b64encode(PNG).decode()
        self.status = 401
        with self.assertRaises(Exception) as result:
            self.upload(image=image)
        self.assertEqual(result.exception.status, 503)
        self.assertNotIn("test-application-token", str(result.exception))
        self.assertEqual(self.call("audio_library")["total"], 0)
        self.assertEqual(
            list(self.backend.profile("listener").audio_library.folder.iterdir()), []
        )
        self.status = 200
        self.assertEqual(self.upload(image=image)["image"], "visual-library:" + ASSET)

    def test_missing_token_fails_without_sending_request(self):
        os.environ["VISUAL_LIBRARY_TOKEN"] = ""
        with self.assertRaises(Exception):
            VisualLibrary().content("visual-library:" + ASSET)
        self.assertEqual(self.requests, [])
