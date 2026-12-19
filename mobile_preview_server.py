#!/usr/bin/env python3
"""Temporary same-origin mobile preview wrapper/proxy for the Arena live preview.
Run the main API on :8000, then this wrapper on :8001."""
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

UPSTREAM=os.environ.get("UPSTREAM","http://127.0.0.1:8000")
PORT=int(os.environ.get("PORT","8001"))
class PreviewHandler(BaseHTTPRequestHandler):
    def log_message(self,fmt,*args): pass
    def _send(self,code,headers,body):
        self.send_response(code)
        for key in ("Content-Type","Cache-Control","Content-Length","Last-Modified","ETag"):
            if key in headers:self.send_header(key,headers[key])
        if "Content-Length" not in headers:self.send_header("Content-Length",str(len(body)))
        self.send_header("X-Content-Type-Options","nosniff")
        self.end_headers()
        if body:self.wfile.write(body)
    def _handle(self):
        path=self.path.split("?",1)[0]
        if path in ("/","/index.html"):
            try:
                data=open(os.path.join(os.path.dirname(__file__),"mobile-preview.html"),"rb").read()
                return self._send(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"},data)
            except OSError:return self._send(500,{"Content-Type":"text/plain"},b"Mobile preview page missing")
        upstream_path=path
        if path=="/app" or path.startswith("/app/"):
            upstream_path=path[4:] or "/"
        if not upstream_path.startswith("/"):upstream_path="/"+upstream_path
        url=UPSTREAM+upstream_path+("?"+self.path.split("?",1)[1] if "?" in self.path else "")
        body=self.rfile.read(int(self.headers.get("Content-Length",0))) if self.headers.get("Content-Length") else None
        headers={k:v for k,v in self.headers.items() if k.lower() not in ("host","connection","content-length","accept-encoding")}
        req=Request(url,data=body,headers=headers,method=self.command)
        try:
            with urlopen(req,timeout=30) as res:return self._send(res.status,res.headers,res.read())
        except HTTPError as e:return self._send(e.code,e.headers,e.read())
        except (URLError,TimeoutError) as e:return self._send(502,{"Content-Type":"text/plain; charset=utf-8"},("Preview backend unavailable: "+str(e)).encode())
    do_GET=_handle;do_POST=_handle;do_PUT=_handle;do_DELETE=_handle;do_OPTIONS=_handle
class PreviewServer(ThreadingHTTPServer):
    request_queue_size=128;daemon_threads=True;block_on_close=False
if __name__=="__main__":
    print(f"Mobile viewport preview on http://0.0.0.0:{PORT}, proxying app/API to {UPSTREAM}",flush=True)
    PreviewServer(("0.0.0.0",PORT),PreviewHandler).serve_forever()
