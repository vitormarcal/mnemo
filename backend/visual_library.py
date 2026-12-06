"""Optional server-side Visual Library storage; credentials never leave the backend."""

import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid

if __package__:
    from .errors import Error
else:
    from errors import Error

MAX_IMAGE = 5 * 1024 * 1024
PREFIX = "visual-library:"


def unavailable():
    return Error(
        503,
        "visual_library_unavailable",
        "Não foi possível acessar o Visual Library. Confira a configuração e tente novamente.",
    )


class VisualLibrary:
    def __init__(self):
        self.enabled = (
            os.environ.get("VISUAL_LIBRARY_ENABLED", "false").lower() == "true"
        )
        self.base_url = os.environ.get("VISUAL_LIBRARY_BASE_URL", "").rstrip("/")
        self.token = os.environ.get("VISUAL_LIBRARY_TOKEN", "")

    def request(self, path, body=None, content_type=None, maximum=MAX_IMAGE):
        parsed = urllib.parse.urlsplit(self.base_url)
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or not self.token
            or any(ord(c) < 33 or ord(c) > 126 for c in self.token)
        ):
            raise unavailable()
        headers = {"Authorization": f"Bearer {self.token}"}
        if content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(
            self.base_url + path, data=body, headers=headers
        )

        # A redirect must never forward the application token to another host.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None

        try:
            opener = urllib.request.build_opener(NoRedirect)
            with opener.open(request, timeout=10) as response:
                data = response.read(maximum + 1)
                if len(data) > maximum:
                    raise ValueError("Response too large")
                return data, response.headers.get_content_type()
        except urllib.error.HTTPError as error:
            error.close()
            raise unavailable() from None
        except Exception:
            # Do not include remote bodies, URLs, or credentials in errors.
            raise unavailable() from None

    def upload(self, image, entity_id):
        if not image or not self.enabled:
            return image
        media_type, encoded = image.split(";base64,", 1)
        mime = media_type.removeprefix("data:")
        boundary = "mnemo-" + uuid.uuid4().hex
        parts = []
        for name, value in {
            "source": "mnemo",
            "tags": json.dumps(["mnemo", "história"], ensure_ascii=False),
            "hiddenFromGallery": "false",
            "sourceReference": json.dumps(
                {"entityType": "audio_story", "entityId": entity_id}
            ),
        }.items():
            parts.append(
                f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
            )
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="story"\r\nContent-Type: {mime}\r\n\r\n'.encode()
            + base64.b64decode(encoded)
            + f"\r\n--{boundary}--\r\n".encode()
        )
        data, _ = self.request(
            "/api/assets",
            b"".join(parts),
            f"multipart/form-data; boundary={boundary}",
            maximum=65536,
        )
        try:
            asset_id = str(uuid.UUID(json.loads(data)["id"]))
        except (ValueError, KeyError, TypeError):
            raise unavailable() from None
        return PREFIX + asset_id

    def content(self, reference):
        asset_id = reference.removeprefix(PREFIX)
        if not re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", asset_id):
            raise unavailable()
        data, mime = self.request(f"/api/assets/{asset_id}/content")
        if mime not in ("image/png", "image/jpeg", "image/webp") or not data:
            raise unavailable()
        return {"data": base64.b64encode(data).decode(), "content_type": mime}
