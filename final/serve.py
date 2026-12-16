# A local web server for working on the game: like `python3 -m http.server`,
# but it tells the browser never to keep old copies of the files, so a normal
# reload always shows the latest changes.
#
#   cd CandiceLee_cfgi        (the repo folder)
#   python3 final/serve.py    then open http://localhost:8000/final/
import http.server
import socketserver


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(('', 8000), NoCache) as httpd:
    print('serving on http://localhost:8000/final/')
    httpd.serve_forever()
