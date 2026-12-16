from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

# Only serve the local kayak and its runtime dependencies.
files = {
    '/', '/index.html', '/kayak.svg', '/main.js', '/lake.js', '/physics.js',
    '/outfitting.js', '/textures/cove.png', '/textures/dry_river_pebbles_diff.webp',
    '/textures/gravelly_sand_diff.webp', '/node_modules/three/build/three.module.js',
    '/node_modules/three/build/three.core.js',
}


class Preview(SimpleHTTPRequestHandler):
    def send_head(self):
        if urlsplit(self.path).path in files:
            return super().send_head()
        self.send_error(404)


ThreadingHTTPServer(('127.0.0.1', 5173), Preview).serve_forever()
