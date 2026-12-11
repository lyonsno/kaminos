"""Local collections of observed model replies, with conversation-level holdouts."""
import json
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime
from uuid import UUID


def identifier(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError("Invalid collection or conversation ID")
    return value


def string(value, field):
    if not isinstance(value, str):
        raise ValueError(f"Expected text for {field}")
    return value


def capture_identity(capture):
    if not isinstance(capture, dict):
        raise ValueError("Choose an observed reply")
    model = capture["model"]
    if (not isinstance(model, dict) or model.get("name") != "Qwen3.5-9B"
            or model.get("backend") != "webgpu"
            or not re.fullmatch(r"[a-f0-9]{64}", model.get("manifestSha256") or "")):
        raise ValueError("Expected the observed Qwen3.5-9B WebGPU package")
    source = model.get("source")
    if not isinstance(source, dict) or source.get("baseRole") != "qwen" or not source.get("sourceRevision"):
        raise ValueError("Choose a revision-identified Qwen base package")
    delta = model.get("delta")
    if delta is not None and (not isinstance(delta, dict) or delta.get("enabled") is not False):
        raise ValueError("Choose a reply from Base Qwen")
    identifier(capture["conversation"])
    index = capture["turn"]
    messages = capture["messages"]
    if type(index) is not int or index < 0 or not isinstance(messages, list) or len(messages) != 2*index+2:
        raise ValueError("The conversation prefix must end at the marked turn")
    for i, message in enumerate(messages):
        role = "system" if i == 0 else ("user" if i % 2 else "assistant")
        if not isinstance(message, dict) or message.get("role") != role or not isinstance(message.get("content"), str):
            raise ValueError("Incomplete conversation prefix")
    for field in ("inputIds", "replyIds"):
        seq = capture[field]
        if not isinstance(seq, list) or (field == "inputIds" and not seq) or any(type(t) is not int or t < 0 for t in seq):
            raise ValueError("Invalid observed token sequence")
    if capture.get("finishReason") not in {"eos","capacity","length"}:
        raise ValueError("Only completed generation results can be marked")
    if capture["finishReason"] == "eos" and type(capture.get("stopTokenId")) is not int:
        raise ValueError("Missing observed stop token")
    string(capture["reply"], "reply")
    datetime.fromisoformat(string(capture["observedAt"], "capture time").replace("Z", "+00:00"))
    if not isinstance(capture.get("sampling"), dict):
        raise ValueError("Missing sampling settings")
    return model["manifestSha256"]


class AblationStore:
    def __init__(self, root):
        self.root = root

    @contextmanager
    def database(self):
        self.root.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.root / "ablation.sqlite3")) as db:
            db.row_factory = sqlite3.Row
            db.executescript("""
                CREATE TABLE IF NOT EXISTS collections(
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, model TEXT);
                CREATE TABLE IF NOT EXISTS examples(
                    collection TEXT, conversation TEXT, turn INTEGER, label TEXT, split TEXT, note TEXT,
                    capture TEXT NOT NULL, PRIMARY KEY(collection,conversation,turn));
            """)
            with db:
                yield db

    def index(self):
        with self.database() as db:
            return [dict(row) for row in db.execute(
                "SELECT id,name,description,model,(SELECT count(*) FROM examples e WHERE e.collection=c.id) AS count "
                "FROM collections c ORDER BY rowid DESC")]

    def collection(self, key):
        with self.database() as db:
            db.execute("BEGIN")
            row = db.execute("SELECT * FROM collections WHERE id=?", (identifier(key),)).fetchone()
            if row is None:
                raise ValueError("Collection unavailable")
            examples = []
            for e in db.execute("SELECT label,split,note,capture FROM examples WHERE collection=? ORDER BY rowid", (key,)):
                examples.append({**dict(e), "capture": json.loads(e["capture"])})
            return {"schema":"kaminos.ablation-collection.v1", **dict(row), "examples":examples}

    def change(self, request):
        action, key = request["action"], identifier(request["collection"])
        with self.database() as db:
            db.execute("BEGIN IMMEDIATE")
            if action == "create":
                name = string(request["name"], "name").strip()
                description = string(request["description"], "description").strip()
                if not name or not description:
                    raise ValueError("Give the behavior a name and describe what counts")
                db.execute("INSERT INTO collections(id,name,description) VALUES(?,?,?)", (key,name,description))
                return key
            row = db.execute("SELECT model FROM collections WHERE id=?", (key,)).fetchone()
            if row is None:
                raise ValueError("Collection unavailable")
            label, split, note = request["label"], request["split"], string(request["note"], "note")
            if label not in ("present","absent") or split not in ("discovery","held-out"):
                raise ValueError("Choose a label and a use for this conversation")
            if action == "save":
                capture = request["capture"]
                digest = capture_identity(capture)
                if row["model"] and row["model"] != digest:
                    raise ValueError("This collection uses a different model package")
                db.execute("UPDATE collections SET model=? WHERE id=?", (digest,key))
                conv, turn = capture["conversation"], capture["turn"]
                other = db.execute("SELECT split FROM examples WHERE collection=? AND conversation=? LIMIT 1", (key,conv)).fetchone()
                if other and other["split"] != split:
                    raise ValueError("Keep all replies from a conversation in the same split")
                raw = json.dumps(capture,sort_keys=True, separators=(",",":"),allow_nan=False)
                existing = db.execute("SELECT capture FROM examples WHERE collection=? AND conversation=? AND turn=?", (key,conv,turn)).fetchone()
                if existing and existing["capture"] != raw:
                    raise ValueError("This turn already has a different saved observation")
                db.execute("INSERT INTO examples VALUES(?,?,?,?,?,?,?) ON CONFLICT(collection,conversation,turn) "
                           "DO UPDATE SET label=excluded.label,note=excluded.note", (key,conv,turn,label,split,note,raw))
            elif action == "annotate":
                conv, turn = identifier(request["conversation"]), request["turn"]
                if type(turn) is not int or db.execute("UPDATE examples SET label=?,note=? WHERE collection=? AND conversation=? AND turn=?",
                              (label,note,key,conv,turn)).rowcount != 1:
                    raise ValueError("Saved turn unavailable")
                db.execute("UPDATE examples SET split=? WHERE collection=? AND conversation=?", (split,key,conv))
            else:
                raise ValueError("Unknown collection action")
        return key
