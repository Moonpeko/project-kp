(async function () {
  async function api(path, opt = {}) {
    const headers = { Authorization: "Bearer " + (sessionStorage.getItem("token") || "") };
    if (opt.json) { headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(opt.json); }
    const res = await fetch(path, { ...opt, headers });
    if (res.status === 401 && path !== "/api/login") { sessionStorage.clear(); location.reload(); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Permintaan gagal (" + res.status + ")");
    return data;
  }
  window.api = api;

  if (!sessionStorage.getItem("token")) {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;inset:0;z-index:9999;background:#004c97;display:grid;place-items:center";
    box.innerHTML = `<form style="background:#fff;padding:24px;border-radius:12px;display:grid;gap:10px;width:260px">
      <b>Login Monitoring</b><input name="u" placeholder="Username" required>
      <input name="p" type="password" placeholder="Password" required>
      <button class="btn-primary">Masuk</button><small style="color:#dc2626"></small></form>`;
    document.body.appendChild(box);
    box.firstChild.onsubmit = async e => {
      e.preventDefault();
      const f = e.target;
      try {
        const r = await api("/api/login", { method: "POST", json: { username: f.u.value, password: f.p.value } });
        sessionStorage.setItem("token", r.token);
        sessionStorage.setItem("role", r.role);
        location.reload();
      } catch (err) { f.querySelector("small").textContent = err.message; }
    };
    return;
  }

  try {
    [window.locations, window.SERVER_ASSETS] = await Promise.all([api("/api/locations"), api("/api/assets")]);
  } catch (err) { alert("Gagal memuat data: " + err.message); return; }

  const s = document.createElement("script");
  s.src = "/js/app.js?v=5";
  s.onload = () => {
    const hide = ["resetDataBtn", "ftResetData", "ftAutoKeypoint"];
    if (sessionStorage.getItem("role") !== "admin") hide.push("uploadBtn", "ftFileInput");
    hide.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = "none"; });
    document.getElementById("dataSourceBadge").textContent = "Server";
    document.getElementById("uploadStatus").textContent = "Data dimuat " + new Date().toLocaleString("id-ID") + ". Muat ulang untuk data terbaru.";
    const out = document.createElement("button");
    out.className = "btn-outline";
    out.textContent = "Keluar";
    out.onclick = () => { sessionStorage.clear(); location.reload(); };
    document.querySelector(".topbar-right").appendChild(out);
  };
  document.body.appendChild(s);
})();
