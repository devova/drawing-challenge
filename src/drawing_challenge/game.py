import base64
import binascii
import hashlib
import io
import json
import re
import secrets
import time
from pathlib import Path
from typing import Annotated

import qrcode
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field, StrictInt, StringConstraints, field_validator

STATIC = Path(__file__).parent / "static"
AVATARS = dict(zip("🎅 🤶 🦌 ⛄ 🎄 🧝 🐧 🦊 🍪 🎁 🔔 🧦".split(), [
    "Santa", "Mrs. Claus", "Reindeer", "Snowman", "Christmas tree", "Elf",
    "Penguin", "Fox", "Cookie", "Present", "Bell", "Stocking",
], strict=True))
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24)]
FEATURE_BYTES = 64 * 64
MAX_IMAGE_BYTES = 1024 * 1024


def now_ms() -> int:
    return time.monotonic_ns() // 1_000_000


def validate_board_png(data: bytes | bytearray, label: str) -> None:
    try:
        with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
            if image.size != (512, 512) or getattr(image, "is_animated", False):
                raise ValueError("Expected one 512 × 512 image")
            image.verify()
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(422, f"{label} must be a valid 512 × 512 PNG.") from error


class Features(BaseModel):
    outline: str = Field(max_length=5464)
    distances: str = Field(max_length=5464)
    aspect: float = Field(ge=1 / 64, le=64)

    @field_validator("outline", "distances")
    @classmethod
    def validate_grid(cls, encoded: str) -> str:
        try:
            grid = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError("Invalid feature grid") from error
        if len(grid) != FEATURE_BYTES:
            raise ValueError("Invalid feature grid size")
        return encoded


class Round(BaseModel):
    name: Name
    duration: StrictInt = Field(ge=1, le=180)
    filename: str = Field(pattern=r"^[a-z0-9-]{1,70}\.png$")
    features: Features | None = None


class Schedule(BaseModel):
    rounds: list[Round] = Field(min_length=1, max_length=24)


class Join(BaseModel):
    name: Name
    avatar: str


class Submission(BaseModel):
    round_id: str = Field(max_length=40)
    score: StrictInt = Field(ge=0, le=100)
    drawing: str | None = Field(default=None, max_length=4 * ((MAX_IMAGE_BYTES + 2) // 3))


class Game:
    def __init__(self, rounds: list[Round]):
        self.rounds = rounds
        self.players = {}
        self.drawings: dict[int, dict[str, tuple[str, bytes]]] = {}
        self.index = -1
        self.round_id = ""
        self.final_round_count: int | None = None
        self.winners_revealed_at: int | None = None
        self.preview_start = self.preview_end = self.draw_end = self.close_at = 0

    def phase(self, now: int) -> str:
        if self.index == -1:
            return "lobby"
        if self.final_round_count is not None:
            return "finished"
        if now < self.preview_end:
            return "preview"
        if now < self.draw_end:
            return "drawing"
        if now < self.close_at:
            return "scoring"
        return "finished" if self.index == len(self.rounds) - 1 else "between"

    def advance(self, now: int) -> None:
        self.index += 1
        # Keep the previous round for the gallery if the host ends the game early.
        self.drawings.pop(self.index - 2, None)
        self.round_id = secrets.token_hex(12)
        self.preview_start = now + 1_500
        self.preview_end = self.preview_start + 5_000
        self.draw_end = self.preview_end + self.rounds[self.index].duration * 1_000
        self.close_at = self.draw_end + 3_000

    def completed_rounds(self, now: int) -> int:
        if self.final_round_count is not None:
            return self.final_round_count
        return max(0, self.index + int(now >= self.close_at))

    def finish(self, now: int) -> bool:
        completed = self.completed_rounds(now)
        if completed == 0 or self.phase(now) == "finished":
            return False
        if completed == self.index:
            self.drawings.pop(self.index, None)
            for player in self.players.values():
                player["scores"].pop(self.index, None)
        self.final_round_count = completed
        return True

    def player_drawing(self, player: dict) -> tuple[str, bytes] | None:
        return self.drawings.get(self.index, {}).get(player["name"])

    def gallery_round(self, now: int) -> int | None:
        if self.phase(now) not in {"between", "finished"}:
            return None
        return self.completed_rounds(now) - 1

    def gallery(self, now: int) -> dict | None:
        index = self.gallery_round(now)
        if index is None:
            return None
        round_spec = self.rounds[index]
        pictures = self.drawings.get(index, {})
        entries = [
            {"name": player["name"], "score": player["scores"][index],
             "drawing_id": pictures[player["name"]][0] if player["name"] in pictures else None}
            for player in self.players.values() if index in player["scores"]
        ]
        entries.sort(key=lambda entry: -entry["score"])
        return {"round_number": index + 1, "name": round_spec.name,
                "filename": round_spec.filename, "entries": entries}

    def rankings(self, now: int) -> list[dict]:
        rows = [
            {"name": p["name"], "avatar": p["avatar"], "scores": p["scores"],
             "total": sum(p["scores"].values()), "online": now - p["seen"] < 10_000}
            for p in self.players.values()
        ]
        rows.sort(key=lambda row: -row["total"])
        for index, row in enumerate(rows):
            row["rank"] = index + 1
        return rows

    def snapshot(self, now: int, *, host: bool = False, player: dict | None = None) -> dict:
        phase = self.phase(now)
        state = {"phase": phase, "now": now, "round_number": self.index + 1,
                 "round_count": len(self.rounds), "completed_rounds": self.completed_rounds(now),
                 "current": None}
        if self.index >= 0:
            current = self.rounds[self.index]
            state["current"] = {
                "id": self.round_id, "name": current.name, "duration": current.duration,
                "filename": current.filename if host or phase == "preview" else None,
                "preview_start": self.preview_start, "preview_end": self.preview_end,
                "draw_end": self.draw_end, "close_at": self.close_at,
            }
        if host or (phase == "finished" and self.winners_revealed_at is not None):
            state["rankings"] = self.rankings(now)
            state["winners_revealed_at"] = self.winners_revealed_at
        if host:
            state["winners_revealed"] = self.winners_revealed_at is not None
            state["gallery"] = self.gallery(now)
            state["submitted"] = sum(self.index in p["scores"] for p in self.players.values())
        if player is not None:
            drawing = self.player_drawing(player)
            state["player"] = {
                "name": player["name"], "avatar": player["avatar"],
                "score": player["scores"].get(self.index), "total": sum(player["scores"].values()),
                "drawing_id": drawing[0] if drawing else None,
            }
        return state


def create_app(data_dir: Path, origin: str, public: bool = False) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.state.host_key = secrets.token_urlsafe(32)
    schedule_path = data_dir / "rounds.json"
    source = schedule_path if schedule_path.exists() else STATIC / "rounds.json"
    game = Game(Schedule.model_validate_json(source.read_bytes()).rounds)
    uploads = data_dir / "templates"
    player_url = f"{origin}/play"

    def host_access(request: Request) -> None:
        cookie = request.cookies.get("host_key", "")
        if not secrets.compare_digest(cookie.encode(), app.state.host_key.encode()):
            raise HTTPException(403, "Use the host link printed in the terminal.")

    def template_path(filename: str) -> Path:
        if not re.fullmatch(r"[a-z0-9-]{1,70}\.png", filename):
            raise HTTPException(404, "Template not found.")
        bundled = STATIC / "templates" / filename
        candidate = bundled if bundled.is_file() else uploads / filename
        if not candidate.is_file():
            raise HTTPException(404, "Template not found.")
        return candidate

    def get_player(request: Request) -> dict:
        player = game.players.get(request.headers.get("X-Player-Key", ""))
        if player is None:
            raise HTTPException(401, "Please join the game again.")
        player["seen"] = now_ms()
        return player

    @app.get("/")
    async def index():
        return RedirectResponse("/play")

    @app.get("/play")
    async def play():
        return FileResponse(STATIC / "player.html")

    @app.get("/host")
    async def host(request: Request, key: str = ""):
        if key and secrets.compare_digest(key.encode(), app.state.host_key.encode()):
            response = RedirectResponse("/host", status_code=303)
            response.set_cookie("host_key", key, httponly=True, samesite="strict", secure=request.url.scheme == "https")
            response.headers["Referrer-Policy"] = "no-referrer"
            return response
        host_access(request)
        return FileResponse(STATIC / "host.html")

    @app.get("/templates/{filename}")
    async def template(filename: str):
        return FileResponse(template_path(filename), media_type="image/png",
                            headers={"Cache-Control": "public, max-age=86400"})

    @app.get("/api/join-options")
    async def join_options():
        return {"avatars": AVATARS}

    @app.post("/api/join", status_code=201)
    async def join(payload: Join):
        now = now_ms()
        phase = game.phase(now)
        if phase != "lobby":
            raise HTTPException(409, "A game is in progress. You can join when the host opens the lobby.")
        if payload.avatar not in AVATARS:
            raise HTTPException(422, "Choose an avatar from the list.")
        if any(p["name"].casefold() == payload.name.casefold() for p in game.players.values()):
            raise HTTPException(409, "That name is taken. Pick another name.")
        if len(game.players) >= 100:
            raise HTTPException(409, "This lobby is full.")
        key = secrets.token_urlsafe(24)
        game.players[key] = {"name": payload.name, "avatar": payload.avatar, "scores": {}, "seen": now}
        return {"key": key, "state": game.snapshot(now, player=game.players[key])}

    @app.get("/api/player")
    async def player_state(player: Annotated[dict, Depends(get_player)]):
        return game.snapshot(now_ms(), player=player)

    @app.get("/api/player/drawings/{drawing_id}")
    async def submitted_drawing(drawing_id: str, player: Annotated[dict, Depends(get_player)]):
        drawing = game.player_drawing(player)
        if drawing is None or drawing[0] != drawing_id:
            raise HTTPException(404, "Drawing not found.")
        return Response(drawing[1], media_type="image/png", headers={"X-Content-Type-Options": "nosniff"})

    @app.get("/api/features/{round_id}")
    async def features(round_id: str, _: Annotated[dict, Depends(get_player)]):
        if game.round_id != round_id or game.phase(now_ms()) not in {"preview", "drawing", "scoring"}:
            raise HTTPException(404, "This round has ended.")
        return game.rounds[game.index].features

    @app.post("/api/submit")
    async def submit(payload: Submission, player: Annotated[dict, Depends(get_player)]):
        now = now_ms()
        if payload.round_id != game.round_id or game.index < 0:
            raise HTTPException(409, "This round has ended.")
        if game.index not in player["scores"]:
            if game.phase(now) not in {"drawing", "scoring"}:
                raise HTTPException(409, "The round is closed for submissions.")
            if payload.drawing is not None:
                try:
                    drawing = base64.b64decode(payload.drawing, validate=True)
                except (ValueError, binascii.Error) as error:
                    raise HTTPException(422, "Invalid drawing image.") from error
                if len(drawing) > MAX_IMAGE_BYTES:
                    raise HTTPException(413, "Drawing must be under 1 MB.")
                validate_board_png(drawing, "Drawing")
                game.drawings.setdefault(game.index, {})[player["name"]] = (secrets.token_hex(12), drawing)
            player["scores"][game.index] = payload.score
        return game.snapshot(now, player=player)

    host_only = [Depends(host_access)]

    @app.get("/api/host", dependencies=host_only)
    async def host_state():
        return game.snapshot(now_ms(), host=True)

    @app.get("/api/host/drawings/{drawing_id}", dependencies=host_only)
    async def round_drawing(drawing_id: str):
        index = game.gallery_round(now_ms())
        if index is not None:
            for image_id, data in game.drawings.get(index, {}).values():
                if image_id == drawing_id:
                    return Response(data, media_type="image/png", headers={"X-Content-Type-Options": "nosniff"})
        raise HTTPException(404, "Drawing not found.")

    @app.get("/api/host/settings", dependencies=host_only)
    async def settings():
        return {"rounds": game.rounds, "join_url": player_url, "public": public}

    @app.get("/api/host/qr", dependencies=host_only)
    async def qr():
        output = io.BytesIO()
        qrcode.make(player_url).save(output, format="PNG")
        return Response(output.getvalue(), media_type="image/png")

    @app.post("/api/host/templates", dependencies=host_only, status_code=201)
    async def upload(request: Request):
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_IMAGE_BYTES:
                raise HTTPException(413, "Template must be under 1 MB after conversion.")
            data.extend(chunk)
        validate_board_png(data, "Template")
        filename = f"custom-{hashlib.sha256(data).hexdigest()}.png"
        uploads.mkdir(parents=True, exist_ok=True)
        destination = uploads / filename
        if not destination.exists():
            temporary = destination.with_suffix(".tmp")
            temporary.write_bytes(data)
            temporary.replace(destination)
        return {"filename": filename}

    @app.put("/api/host/rounds", dependencies=host_only)
    async def save(schedule: Schedule):
        if game.phase(now_ms()) != "lobby":
            raise HTTPException(409, "Rounds can only be edited while the lobby is open.")
        for item in schedule.rounds:
            template_path(item.filename)
            if item.features is None:
                raise HTTPException(422, f"Compile the template for {item.name}.")
        data_dir.mkdir(parents=True, exist_ok=True)
        temporary = schedule_path.with_suffix(".tmp")
        temporary.write_text(schedule.model_dump_json(indent=2) + "\n", encoding="utf-8")
        temporary.replace(schedule_path)
        game.rounds = schedule.rounds
        return game.snapshot(now_ms(), host=True)

    @app.post("/api/host/action/{action}", dependencies=host_only)
    async def control(action: str):
        now = now_ms()
        phase = game.phase(now)
        if action == "start" and phase == "lobby":
            if not any(now - player["seen"] < 10_000 for player in game.players.values()):
                raise HTTPException(409, "Wait for at least one player to join.")
            if any(item.features is None for item in game.rounds):
                raise HTTPException(409, "Save the rounds before starting the game.")
            game.advance(now)
        elif action == "next" and phase == "between":
            game.advance(now)
        elif action == "finish":
            if phase != "finished" and not game.finish(now):
                raise HTTPException(409, "Finish the game after at least one round has closed.")
        elif action == "reveal" and phase == "finished":
            if game.winners_revealed_at is None:
                game.winners_revealed_at = now
        elif action == "reset" and phase == "finished":
            game.index = -1
            game.drawings.clear()
            game.final_round_count = None
            game.winners_revealed_at = None
            game.round_id = ""
            game.players = {
                key: player for key, player in game.players.items() if now - player["seen"] < 10_000
            }
            for player in game.players.values():
                player["scores"] = {}
        else:
            raise HTTPException(409, "That action is unavailable right now.")
        return game.snapshot(now, host=True)

    @app.middleware("http")
    async def cache_policy(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith(("/api/", "/host")):
            response.headers["Cache-Control"] = "no-store"
        return response

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app
