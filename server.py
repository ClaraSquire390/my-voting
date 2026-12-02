import hashlib
import hmac
import json
import os
import secrets
import sqlite3
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse


ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("DATA_DIR", ROOT / "data"))
PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
SECURE_COOKIE = os.environ.get("SECURE_COOKIE", "0") == "1"
if not PASSWORD:
    raise SystemExit("Set the ADMIN_PASSWORD environment variable before starting the server.")
DATA_DIR.mkdir(parents=True, exist_ok=True)
DATABASE = DATA_DIR / "votes.sqlite3"


def connect():
    db = sqlite3.connect(DATABASE, timeout=10)
    db.execute("PRAGMA foreign_keys = ON")
    return db


with connect() as db:
    db.executescript("""
        CREATE TABLE IF NOT EXISTS rooms (
            id TEXT PRIMARY KEY, question TEXT NOT NULL,
            first TEXT NOT NULL, second TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS votes (
            room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            round INTEGER NOT NULL CHECK(round IN (1, 2)),
            voter TEXT NOT NULL,
            choice INTEGER NOT NULL CHECK(choice IN (0, 1)),
            PRIMARY KEY(room_id, round, voter)
        );
    """)

ADMIN_TOKEN = hmac.new(PASSWORD.encode(), b"debate-admin-session", hashlib.sha256).hexdigest()


class Handler(BaseHTTPRequestHandler):
    def cookie(self, name):
        jar = cookies.SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except cookies.CookieError:
            return ""
        return jar[name].value if name in jar else ""

    def set_cookie(self, name, value, max_age):
        secure = "; Secure" if SECURE_COOKIE else ""
        self.send_header("Set-Cookie", f"{name}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}")

    def authorized(self):
        return hmac.compare_digest(self.cookie("admin"), ADMIN_TOKEN)

    def respond(self, status, payload, voter=None, admin=None):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if voter:
            self.set_cookie("voter", voter, 60 * 60 * 24 * 365 * 5)
        if admin is not None:
            self.set_cookie("admin", admin, 60 * 60 * 24 * 7 if admin else 0)
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Ожидается JSON-запрос.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Некорректный размер запроса.")
        if length <= 0 or length > 16384:
            raise ValueError("Некорректный размер запроса.")
        try:
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            raise ValueError("Некорректный JSON.")
        if not isinstance(data, dict):
            raise ValueError("Ожидается объект JSON.")
        return data

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/rooms":
            voter = self.cookie("voter")
            new_voter = None
            if len(voter) != 64 or any(c not in "0123456789abcdef" for c in voter):
                voter = new_voter = secrets.token_hex(32)
            with connect() as db:
                rooms = []
                for room_id, question, first, second in db.execute(
                    "SELECT id, question, first, second FROM rooms ORDER BY rowid DESC"
                ):
                    counts = [[0, 0], [0, 0]]
                    mine = [None, None]
                    for round_number, choice, count in db.execute(
                        "SELECT round, choice, COUNT(*) FROM votes WHERE room_id = ? GROUP BY round, choice",
                        (room_id,),
                    ):
                        counts[round_number - 1][choice] = count
                    for round_number, choice in db.execute(
                        "SELECT round, choice FROM votes WHERE room_id = ? AND voter = ?", (room_id, voter)
                    ):
                        mine[round_number - 1] = choice
                    rooms.append({"id": room_id, "question": question, "names": [first, second],
                                  "counts": counts, "mine": mine})
            self.respond(200, {"rooms": rooms, "admin": self.authorized()}, voter=new_voter)
            return
        files = {"/": ("index.html", "text/html; charset=utf-8"),
                 "/admin": ("index.html", "text/html; charset=utf-8"),
                 "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                 "/style.css": ("style.css", "text/css; charset=utf-8")}
        if path not in files:
            self.respond(404, {"error": "Страница не найдена."})
            return
        filename, content_type = files[path]
        content = (ROOT / filename).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        try:
            self.handle_post()
        except ValueError as error:
            self.respond(400, {"error": str(error)})
        except sqlite3.Error as error:
            print(f"Database error: {error}", flush=True)
            self.respond(500, {"error": "Ошибка сохранения данных. Попробуйте ещё раз."})

    def handle_post(self):
        path = urlparse(self.path).path
        data = self.read_json()
        if path == "/api/login":
            password = data.get("password")
            if not isinstance(password, str) or not hmac.compare_digest(password.encode(), PASSWORD.encode()):
                self.respond(403, {"error": "Неверный пароль."})
                return
            self.respond(200, {"ok": True}, admin=ADMIN_TOKEN)
            return
        if path == "/api/logout":
            self.respond(200, {"ok": True}, admin="")
            return
        if path == "/api/vote":
            voter = self.cookie("voter")
            room_id, round_number, choice = data.get("room"), data.get("round"), data.get("choice")
            if (not isinstance(room_id, str) or type(round_number) is not int or round_number not in (1, 2)
                    or type(choice) is not int or choice not in (0, 1)
                    or len(voter) != 64 or any(c not in "0123456789abcdef" for c in voter)):
                raise ValueError("Некорректный голос. Обновите страницу и попробуйте снова.")
            with connect() as db:
                if not db.execute("SELECT 1 FROM rooms WHERE id = ?", (room_id,)).fetchone():
                    self.respond(404, {"error": "Комната не найдена."})
                    return
                try:
                    db.execute("INSERT INTO votes VALUES (?, ?, ?, ?)", (room_id, round_number, voter, choice))
                except sqlite3.IntegrityError:
                    self.respond(409, {"error": "Вы уже проголосовали в этом раунде."})
                    return
            self.respond(200, {"ok": True})
            return
        if not self.authorized():
            self.respond(403, {"error": "Требуется вход администратора."})
            return
        if path == "/api/rooms":
            values = [data.get(key) for key in ("question", "first", "second")]
            if any(not isinstance(value, str) or not value.strip() or len(value.strip()) > 200 for value in values):
                raise ValueError("Заполните все поля (не более 200 символов каждое).")
            question, first, second = [value.strip() for value in values]
            if first.casefold() == second.casefold():
                raise ValueError("Имена участников должны различаться.")
            with connect() as db:
                db.execute("INSERT INTO rooms VALUES (?, ?, ?, ?)", (secrets.token_hex(16), question, first, second))
            self.respond(201, {"ok": True})
        elif path == "/api/reset":
            with connect() as db:
                db.execute("DELETE FROM votes")
            self.respond(200, {"ok": True})
        elif path == "/api/delete":
            room_id = data.get("room")
            if not isinstance(room_id, str):
                raise ValueError("Некорректная комната.")
            with connect() as db:
                deleted = db.execute("DELETE FROM rooms WHERE id = ?", (room_id,)).rowcount
            self.respond(200 if deleted else 404, {"ok": True} if deleted else {"error": "Комната не найдена."})
        else:
            self.respond(404, {"error": "Действие не найдено."})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    print(f"Listening on 0.0.0.0:{port}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
