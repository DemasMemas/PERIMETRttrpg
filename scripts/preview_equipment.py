"""Локальный запуск предпросмотров на статических файлах проекта."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import webbrowser


STATIC = Path(__file__).resolve().parents[1] / "app" / "static"


class PreviewHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def translate_path(self, path):
        return super().translate_path(path.removeprefix("/static/"))

    def list_directory(self, path):
        self.send_error(404)
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-browser", action="store_true", help="Только вывести адрес")
    parser.add_argument("--zhmurka", action="store_true", help="Открыть проверку анимаций Жмурки")
    args = parser.parse_args()
    handler = partial(PreviewHandler, directory=STATIC)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        page = "zhmurka-preview.html" if args.zhmurka else "belt-preview.html"
        url = f"http://127.0.0.1:{server.server_port}/static/{page}"
        print(url, flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
