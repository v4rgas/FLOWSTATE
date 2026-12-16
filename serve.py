from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

# Only serve the local kayak and its runtime dependencies.
files = {
    '/', '/index.html', '/kayak.svg', '/main.js', '/outfitting.js',
    *('/'+str(p) for pattern in ['engine/*.js','terrain/*.webp'] for p in Path('.').glob(pattern)),
    '/node_modules/three/build/three.module.js',
    '/node_modules/three/build/three.core.js',
}


class Preview(SimpleHTTPRequestHandler):
    def send_head(self):
        if urlsplit(self.path).path in files:
            return super().send_head()
        self.send_error(404)


ThreadingHTTPServer(('127.0.0.1', 5173), Preview).serve_forever()
