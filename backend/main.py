import base64, hashlib, hmac, io, json, math, os, secrets, sys, time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional
import pandas as pd
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parent.parent
URL = os.getenv("DATABASE_URL", f"sqlite:///{ROOT/'backend'/'gis.db'}").replace("postgres://", "postgresql://", 1)
SECRET = os.environ["SECRET_KEY"].encode()
db = create_engine(URL, pool_pre_ping=True)
with db.begin() as c:
    for q in (
        "CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY, pw TEXT, role TEXT)",
        "CREATE TABLE IF NOT EXISTS locations(id INTEGER PRIMARY KEY, data TEXT)",
        "CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, data TEXT)",
        "CREATE TABLE IF NOT EXISTS audit(ts TEXT, username TEXT, action TEXT, detail TEXT)"):
        c.execute(text(q))

def now(): return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
def hashpw(p, salt=None):
    salt = salt or secrets.token_hex(16)
    return salt + "$" + hashlib.pbkdf2_hmac("sha256", p.encode(), salt.encode(), 600_000).hex()
def sign(s): return hmac.new(SECRET, s.encode(), "sha256").hexdigest()
def log(c, u, action, detail):
    c.execute(text("INSERT INTO audit VALUES(:t,:u,:a,:d)"), dict(t=now(), u=u["username"], a=action, d=detail))

def user(authorization: str = Header("")):
    try:
        body, sig = authorization.removeprefix("Bearer ").split(".")
        if not hmac.compare_digest(sig.encode(), sign(body).encode()): raise ValueError
        name, exp = json.loads(base64.urlsafe_b64decode(body))
        if exp < time.time(): raise ValueError
    except ValueError:
        raise HTTPException(401, "Silakan login")
    with db.connect() as c:
        row = c.execute(text("SELECT username, role FROM users WHERE username=:u"), {"u": name}).mappings().first()
    if not row: raise HTTPException(401, "Akun tidak aktif")
    return dict(row)
def admin(u=Depends(user)):
    if u["role"] != "admin": raise HTTPException(403, "Khusus admin")
    return u

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
fails = {}
class Login(BaseModel):
    username: str = Field(max_length=50)
    password: str = Field(max_length=200)

@app.post("/api/login")
def login(p: Login):
    n, since = fails.get(p.username, (0, 0))
    if n >= 5 and time.time() - since < 300: raise HTTPException(429, "Terlalu banyak percobaan, tunggu 5 menit")
    with db.connect() as c:
        row = c.execute(text("SELECT pw, role FROM users WHERE username=:u"), {"u": p.username}).first()
    if not row or not hmac.compare_digest(hashpw(p.password, row[0].split("$")[0]), row[0]):
        fails[p.username] = (n + 1, time.time())
        raise HTTPException(401, "Username atau password salah")
    fails.pop(p.username, None)
    body = base64.urlsafe_b64encode(json.dumps([p.username, time.time() + 12*3600]).encode()).decode()
    return {"token": f"{body}.{sign(body)}", "role": row[1]}

def rows(table):
    with db.connect() as c:
        return [json.loads(r[0]) for r in c.execute(text(f"SELECT data FROM {table} ORDER BY id"))]
@app.get("/api/locations")
def locations(u=Depends(user)): return rows("locations")
@app.get("/api/assets")
def assets(u=Depends(user)): return rows("assets")

Status = Literal["Normal", "Pemeliharaan", "Gangguan", "Belum Terpetakan", "Belum Dicek"]
class Asset(BaseModel):
    id: str = Field(max_length=60, pattern=r"^[\w\-]+$")
    nama_aset: str = Field(max_length=200)
    kategori: str = Field("", max_length=100)
    penyulang: str = Field("", max_length=100)
    sumber_trafo: str | int | float = ""
    kapasitas: str | int | float = ""
    saklar_sld: str | int | float = ""
    lat: str = Field("", max_length=30)
    lng: str = Field("", max_length=30)
    status: str = Field("Normal", max_length=40)
    catatan: str = Field("", max_length=1000)
    ulp: str = Field("", max_length=100)
    cek_koordinat: str = Field("", max_length=300)
    merk: str = Field("", max_length=100)
    no_jtm: str = Field("", max_length=100)
    kd_pln: str = Field("", max_length=100)
    tipe: str = Field("", max_length=100)
    posisi_kini: Literal["", "NC", "NO"] = ""
    posisi_waktu: str = Field("", max_length=30)
    posisi_oleh: str = Field("", max_length=50)
    nc_no: Literal["", "NC", "NO"] = ""
    setting: str = Field("", max_length=300)
    tgl_inspeksi: str = Field("", pattern=r"^(\d{4}-\d{2}-\d{2})?$")

def valid(lat, lng):
    return math.isfinite(lat) and math.isfinite(lng) and -90 <= lat <= 90 and -180 <= lng <= 180
def clean(a, u):
    if a.lat or a.lng:
        try: ok = valid(float(a.lat), float(a.lng))
        except ValueError: ok = False
        if not ok: raise HTTPException(422, f"Koordinat tidak valid: {a.nama_aset}")
    return json.dumps({**a.model_dump(), "updated_at": now(), "updated_by": u["username"]})

class Change(BaseModel):
    lat: str = Field("", max_length=30)
    lng: str = Field("", max_length=30)
    status: Status
    catatan: str = Field("", max_length=1000)
    merk: str = Field("", max_length=100)
    no_jtm: str = Field("", max_length=100)
    kd_pln: str = Field("", max_length=100)
    tipe: str = Field("", max_length=100)
    nc_no: Optional[Literal["", "NC", "NO"]] = None
    posisi_kini: Optional[Literal["", "NC", "NO"]] = None
    setting: Optional[str] = Field(None, max_length=300)
    tgl_inspeksi: str = Field("", pattern=r"^(\d{4}-\d{2}-\d{2})?$")

@app.patch("/api/assets/{aid}")
def update(aid: str, p: Change, u=Depends(user)):
    if p.setting is not None and u["role"] != "admin": raise HTTPException(403, "Setting hanya bisa diubah admin")
    if p.nc_no is not None and u["role"] != "admin": raise HTTPException(403, "Posisi normal hanya bisa diubah admin")
    changes = p.model_dump(exclude_unset=True, exclude_none=True)
    with db.begin() as c:
        old = c.execute(text("SELECT data FROM assets WHERE id=:i"), {"i": aid}).first()
        if not old: raise HTTPException(404, "Aset tidak ditemukan")
        if "posisi_kini" in changes and changes["posisi_kini"] != json.loads(old[0]).get("posisi_kini", ""):
            changes.update(posisi_waktu=now(), posisi_oleh=u["username"])
        prev = json.loads(old[0])
        if any(k in changes and changes[k] != prev.get(k, "") for k in ("lat", "lng")):
            changes["cek_koordinat"] = ""
        data = clean(Asset(**{**json.loads(old[0]), **changes}), u)
        c.execute(text("UPDATE assets SET data=:d WHERE id=:i"), {"d": data, "i": aid})
        log(c, u, "ubah_aset", json.dumps({"id": aid, **changes}))
    return json.loads(data)

@app.put("/api/assets")
def replace_assets(items: list[Asset], u=Depends(admin)):
    if not items or len(items) > 10000: raise HTTPException(400, "Jumlah aset harus 1-10000")
    values = [{"i": a.id, "d": clean(a, u)} for a in items]
    with db.begin() as c:
        c.execute(text("DELETE FROM assets"))
        c.execute(text("INSERT INTO assets VALUES(:i,:d)"), values)
        log(c, u, "import_aset", str(len(items)))
    return rows("assets")

@app.post("/api/locations/upload")
def upload(file: UploadFile = File(...), u=Depends(admin)):
    content = file.file.read(5_000_001)
    if len(content) > 5_000_000: raise HTTPException(413, "File maksimal 5 MB")
    try:
        read = pd.read_csv if (file.filename or "").lower().endswith(".csv") else pd.read_excel
        df = read(io.BytesIO(content), dtype=str).fillna("")
    except Exception:
        raise HTTPException(400, "Gagal membaca file")
    out = []
    for row in df.to_dict("records"):
        low = {str(k).strip().lower(): str(v).strip() for k, v in row.items()}
        def pick(names, d=""): return next((low[n] for n in names.split(",") if low.get(n)), d)[:300]
        try:
            lat = float(pick("lat,latitude,y,lintang").replace(",", "."))
            lng = float(pick("lng,lon,long,longitude,x,bujur").replace(",", "."))
        except ValueError: continue
        if not valid(lat, lng): continue
        i = len(out) + 1
        out.append(dict(id=i, lat=lat, lng=lng,
            name=pick("name,nama,nama_lokasi,nama lokasi,nama_gardu,gardu", f"Lokasi {i}"),
            district=pick("district,kabupaten,wilayah,kota", "Madura"),
            category=pick("category,kategori,jenis,tipe", "Data Excel"),
            status=pick("status,kondisi", "Simulasi"),
            description=pick("description,deskripsi,keterangan,alamat")))
    if not out: raise HTTPException(400, "Tidak ada koordinat valid")
    with db.begin() as c:
        c.execute(text("DELETE FROM locations"))
        c.execute(text("INSERT INTO locations VALUES(:i,:d)"), [{"i": r["id"], "d": json.dumps(r)} for r in out])
        log(c, u, "import_lokasi", str(len(out)))
    return {"count": len(out)}

@app.get("/api/audit")
def audit(u=Depends(admin)):
    with db.connect() as c:
        return [dict(r) for r in c.execute(text("SELECT * FROM audit ORDER BY ts DESC LIMIT 200")).mappings()]

# Hanya folder ini yang bisa diakses publik
for d in ("css", "js", "assets"):
    app.mount(f"/{d}", StaticFiles(directory=ROOT/d), name=d)
@app.get("/")
def index(): return FileResponse(ROOT/"index.html")

if __name__ == "__main__":  # python main.py adduser NAMA admin|teknisi
    import getpass
    _, cmd, name, role = sys.argv
    assert cmd == "adduser" and role in ("admin", "teknisi")
    pw = getpass.getpass("Password (min 10 karakter): ")
    assert len(pw) >= 10, "Password terlalu pendek"
    with db.begin() as c:
        c.execute(text("DELETE FROM users WHERE username=:u"), {"u": name})
        c.execute(text("INSERT INTO users VALUES(:u,:p,:r)"), dict(u=name, p=hashpw(pw), r=role))
    print("Akun tersimpan")