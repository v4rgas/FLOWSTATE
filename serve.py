from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

# Only serve the files the browser loads, listed in site.txt. build.mjs
# copies the same list for deployment.
patterns = Path('site.txt').read_text().split()
files = {'/', *('/'+str(p) for pattern in patterns for p in Path('.').glob(pattern))}


class Preview(SimpleHTTPRequestHandler):
    def send_head(self):
        if urlsplit(self.path).path in files:
            return super().send_head()
        self.send_error(404)


ThreadingHTTPServer(('127.0.0.1', 5173), Preview).serve_forever()
