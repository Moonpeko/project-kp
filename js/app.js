const DEFAULT_CENTER = [-7.05, 113.45];
const DEFAULT_ZOOM = 9;
const LOCATIONS_STORAGE_KEY = "pln_ulp_pmk_locations_v1";

const map = L.map("map", { zoomControl: false }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
window.map = map;

// Basemap
const lightLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; OpenStreetMap contributors',
    className: "clean-light-tiles",
    maxZoom: 19
}).addTo(map);

const satelliteLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
        attribution: "Tiles &copy; Esri",
        maxZoom: 19
    }
);

// Layer Groups
const feederLayer = L.layerGroup().addTo(map);
const userLocationLayer = L.layerGroup().addTo(map);
const plainMarkerLayer = L.layerGroup();
const markerCluster = L.markerClusterGroup({
    maxClusterRadius: 42,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false
}).addTo(map);

// Load initial locations (localStorage -> global locations -> [])
function loadInitialLocations() {
    try {
        const saved = JSON.parse(localStorage.getItem(LOCATIONS_STORAGE_KEY) || "null");
        if (Array.isArray(saved) && saved.length > 0) return saved;
    } catch {
        // abaikan error parse localStorage
    }
    return typeof locations !== "undefined" && Array.isArray(locations) ? [...locations] : [];
}

// State
let activeLocations = loadInitialLocations();
let activeStatus = "all";
let activeDistrict = "all";
let activeCategory = "all";
let isSatellite = false;
let userCoords = null;
let selectedLocation = null;
let summaryChartInstance = null;
let toastTimer = null;

// Elemen UI
const leftSidebar = document.getElementById("leftSidebar");
const rightSidebar = document.getElementById("rightSidebar");
const rightHeaderToggle = document.getElementById("rightHeaderToggle");
const dataSourceBadge = document.getElementById("dataSourceBadge");
const searchInput = document.getElementById("searchInput");
const locationList = document.getElementById("locationList");
const totalLocations = document.getElementById("totalLocations");
const uploadStatus = document.getElementById("uploadStatus");
const excelUpload = document.getElementById("excelUpload");
const resetDataBtn = document.getElementById("resetDataBtn");

const toggleFeeder = document.getElementById("toggleFeeder");
const toggleCluster = document.getElementById("toggleCluster");
const togglePulse = document.getElementById("togglePulse");
const toggleTooltip = document.getElementById("toggleTooltip");
const tbFeederBtn = document.getElementById("tbFeederBtn");

const detailEmpty = document.getElementById("detailEmpty");
const detailContent = document.getElementById("detailContent");
const distanceBox = document.getElementById("distanceBox");
const locationDistance = document.getElementById("locationDistance");
const gmapsBtn = document.getElementById("gmapsBtn");
const chartModal = document.getElementById("chartModal");
const toastEl = document.getElementById("toast");

const STATUS_CONFIG = {
    Normal: { color: "#16a34a", bg: "#dcfce7", text: "#15803d" },
    Pemeliharaan: { color: "#f59e0b", bg: "#fef3c7", text: "#b45309" },
    Gangguan: { color: "#dc2626", bg: "#fee2e2", text: "#b91c1c" },
    Simulasi: { color: "#00a2e9", bg: "#e0f2fe", text: "#0369a1" }
};

function getStatusConfig(status) {
    return STATUS_CONFIG[status] || STATUS_CONFIG.Simulasi;
}

function escapeHtml(v) {
    return String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
}

function setRightPanelExpanded(expanded) {
    rightSidebar.classList.toggle("collapsed", !expanded);
    if (rightHeaderToggle) {
        rightHeaderToggle.setAttribute("aria-expanded", String(expanded));
    }
}

function switchTab(tabName) {
    document.querySelectorAll(".tab-btn").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.getElementById("tabList").classList.toggle("active", tabName === "list");
    document.getElementById("tabDetail").classList.toggle("active", tabName === "detail");
    const tabTagging = document.getElementById("tabTagging");
    if (tabTagging) {
        tabTagging.classList.toggle("active", tabName === "tagging");
    }
}

function createStatusMarker(status) {
    const cfg = getStatusConfig(status);
    const pulseHtml = status === "Gangguan" && togglePulse.checked
        ? '<div class="pulse-ring"></div>'
        : "";
    return L.divIcon({
        className: "custom-marker-wrapper",
        html: `
            <div class="marker-container">
                ${pulseHtml}
                <div class="custom-marker" style="background:${cfg.color};"></div>
            </div>
        `,
        iconSize: [18, 18],
        iconAnchor: [9, 9]
    });
}

function getColumnValue(row, keys, fallback = "") {
    const rowKeys = Object.keys(row);
    for (const target of keys) {
        const found = rowKeys.find(k => k.trim().toLowerCase() === target.toLowerCase());
        if (found !== undefined && row[found] !== null && row[found] !== "") {
            return String(row[found]).trim();
        }
    }
    return fallback;
}

function updateKPIs() {
    const counts = { all: activeLocations.length, Normal: 0, Pemeliharaan: 0, Gangguan: 0, Simulasi: 0 };
    activeLocations.forEach(loc => {
        if (counts[loc.status] !== undefined) counts[loc.status]++;
        else counts.Simulasi++;
    });

    document.getElementById("countAll").textContent = counts.all;
    document.getElementById("countNormal").textContent = counts.Normal;
    document.getElementById("countPemeliharaan").textContent = counts.Pemeliharaan;
    document.getElementById("countGangguan").textContent = counts.Gangguan;
    document.getElementById("countSimulasi").textContent = counts.Simulasi;

    document.getElementById("statTotal").textContent = counts.all;
    const pct = counts.all > 0 ? Math.round((counts.Normal / counts.all) * 100) : 0;
    document.getElementById("statNormalPct").textContent = `${pct}% Normal`;
    document.getElementById("statGangguan").textContent = counts.Gangguan;
    document.getElementById("statPemeliharaanSub").textContent = `${counts.Pemeliharaan} Pemeliharaan`;
}

function renderCategoryGrid() {
    const grid = document.getElementById("categoryGrid");
    const categories = ["all", ...new Set(activeLocations.map(l => l.category).filter(Boolean)).values()];
    if (!categories.includes(activeCategory)) activeCategory = "all";

    grid.innerHTML = "";
    categories.forEach(cat => {
        const btn = document.createElement("button");
        btn.className = `cat-btn${activeCategory === cat ? " active" : ""}`;
        btn.textContent = cat === "all" ? "Semua" : cat;
        btn.title = cat === "all" ? "Semua Kategori" : cat;
        btn.addEventListener("click", () => {
            activeCategory = cat;
            renderCategoryGrid();
            renderLocations();
        });
        grid.appendChild(btn);
    });
}

function formatDistance(m) {
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}

function updateDistanceDisplay() {
    if (userCoords && selectedLocation) {
        const dist = map.distance([userCoords.lat, userCoords.lng], [selectedLocation.lat, selectedLocation.lng]);
        locationDistance.textContent = formatDistance(dist);
        distanceBox.classList.remove("hidden");
    } else {
        distanceBox.classList.add("hidden");
    }
}

function showLocation(loc) {
    selectedLocation = loc;
    const cfg = getStatusConfig(loc.status);

    document.getElementById("locationName").textContent = loc.name;
    document.getElementById("locationDescription").textContent = loc.description;
    document.getElementById("locationDistrict").textContent = loc.district;
    document.getElementById("locationCategory").textContent = loc.category;
    document.getElementById("locationCoordinates").textContent = `${loc.lat}, ${loc.lng}`;

    const badge = document.getElementById("locationStatus");
    badge.textContent = loc.status;
    badge.style.background = cfg.bg;
    badge.style.color = cfg.text;

    gmapsBtn.href = `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`;
    let sv = document.getElementById("streetViewBtn");
    if (!sv) {
        sv = gmapsBtn.cloneNode();
        sv.id = "streetViewBtn";
        sv.textContent = "👁 Lihat Street View";
        gmapsBtn.after(sv);
    }
    sv.href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${loc.lat},${loc.lng}`;
    updateDistanceDisplay();

    detailEmpty.classList.add("hidden");
    detailContent.classList.remove("hidden");
    switchTab("detail");

    if (window.innerWidth <= 960) {
        leftSidebar.classList.add("open");
    }
}

function renderFeederLines(data) {
    feederLayer.clearLayers();
    if (!toggleFeeder.checked || data.length < 2) return;

    const byDistrict = {};
    data.forEach(loc => {
        const key = String(loc.district || "").toLowerCase();
        if (!byDistrict[key]) byDistrict[key] = [];
        byDistrict[key].push(loc);
    });

    Object.values(byDistrict).forEach(group => {
        if (group.length < 2) return;
        const hub = group.find(g => /gardu induk|kantor|ulp|up3/i.test(`${g.category} ${g.name}`)) || group[0];

        group.forEach(target => {
            if (target === hub) return;
            const isFault = target.status === "Gangguan";
            L.polyline([[hub.lat, hub.lng], [target.lat, target.lng]], {
                color: isFault ? "#dc2626" : "#00a2e9",
                weight: isFault ? 2.5 : 2,
                opacity: isSatellite ? 0.85 : 0.65,
                dashArray: "6, 6"
            }).bindTooltip(`Simulasi jalur: ${escapeHtml(hub.name)} → ${escapeHtml(target.name)}`, { sticky: true }).addTo(feederLayer);
        });
    });
}

function renderLocations() {
    const keyword = searchInput.value.toLowerCase().trim();

    const filtered = activeLocations.filter(loc => {
        const matchesSearch =
            String(loc.name || "").toLowerCase().includes(keyword) ||
            String(loc.district || "").toLowerCase().includes(keyword) ||
            String(loc.category || "").toLowerCase().includes(keyword);
        const matchesDistrict = activeDistrict === "all" || String(loc.district || "").toLowerCase() === activeDistrict.toLowerCase();
        const matchesCategory = activeCategory === "all" || String(loc.category || "").toLowerCase() === activeCategory.toLowerCase();
        const matchesStatus = activeStatus === "all" || String(loc.status || "").toLowerCase() === activeStatus.toLowerCase();
        return matchesSearch && matchesDistrict && matchesCategory && matchesStatus;
    });

    markerCluster.clearLayers();
    plainMarkerLayer.clearLayers();

    if (toggleCluster.checked) {
        if (map.hasLayer(plainMarkerLayer)) map.removeLayer(plainMarkerLayer);
        if (!map.hasLayer(markerCluster)) map.addLayer(markerCluster);
    } else {
        if (map.hasLayer(markerCluster)) map.removeLayer(markerCluster);
        if (!map.hasLayer(plainMarkerLayer)) map.addLayer(plainMarkerLayer);
    }

    renderFeederLines(filtered);
    locationList.innerHTML = "";
    totalLocations.textContent = filtered.length;

    if (filtered.length === 0) {
        locationList.innerHTML = '<p class="empty-state">Tidak ada lokasi yang cocok dengan filter.</p>';
        return;
    }

    const targetLayer = toggleCluster.checked ? markerCluster : plainMarkerLayer;

    filtered.forEach(loc => {
        const cfg = getStatusConfig(loc.status);
        const marker = L.marker([loc.lat, loc.lng], {
            icon: createStatusMarker(loc.status)
        });

        if (toggleTooltip.checked) {
            marker.bindTooltip(escapeHtml(loc.name), { direction: "top", offset: [0, -10] });
        }

        marker.on("click", () => {
            showLocation(loc);
            map.flyTo([loc.lat, loc.lng], Math.max(map.getZoom(), 11));
            renderLocations();
        });

        targetLayer.addLayer(marker);

        const card = document.createElement("button");
        card.className = `location-item${selectedLocation && selectedLocation.id === loc.id ? " selected" : ""}`;

        const top = document.createElement("div");
        top.className = "location-item-top";

        const name = document.createElement("strong");
        name.textContent = loc.name;

        const badge = document.createElement("span");
        badge.className = "mini-badge";
        badge.textContent = loc.status;
        badge.style.background = cfg.bg;
        badge.style.color = cfg.text;

        top.appendChild(name);
        top.appendChild(badge);

        const meta = document.createElement("div");
        meta.className = "meta";
        meta.textContent = `${loc.district} • ${loc.category}`;

        card.appendChild(top);
        card.appendChild(meta);

        card.addEventListener("click", () => {
            if (toggleCluster.checked) {
                markerCluster.zoomToShowLayer(marker, () => {
                    showLocation(loc);
                    map.flyTo([loc.lat, loc.lng], Math.max(map.getZoom(), 13));
                });
            } else {
                showLocation(loc);
                map.flyTo([loc.lat, loc.lng], Math.max(map.getZoom(), 13));
            }
        });

        locationList.appendChild(card);
    });
}

function locateUser() {
    if (!navigator.geolocation) {
        showToast("Browser tidak mendukung GPS.");
        return;
    }
    showToast("Mencari lokasi GPS...");
    navigator.geolocation.getCurrentPosition(
        pos => {
            userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            userLocationLayer.clearLayers();
            L.marker([userCoords.lat, userCoords.lng], {
                icon: L.divIcon({
                    className: "custom-marker-wrapper",
                    html: '<div class="user-gps-dot"></div>',
                    iconSize: [14, 14],
                    iconAnchor: [7, 7]
                })
            }).bindTooltip("Posisi Anda", { direction: "top" }).addTo(userLocationLayer);

            map.flyTo([userCoords.lat, userCoords.lng], 13);
            updateDistanceDisplay();
            showToast("Lokasi GPS ditemukan.");
        },
        () => showToast("Izin lokasi ditolak / GPS gagal."),
        { enableHighAccuracy: true, timeout: 10000 }
    );
}

function openSummaryChart() {
    const districts = [...new Set(["Bangkalan", "Sampang", "Pamekasan", "Sumenep", ...activeLocations.map(l => l.district)])];
    const statuses = ["Normal", "Pemeliharaan", "Gangguan", "Simulasi"];
    const colors = { Normal: "#16a34a", Pemeliharaan: "#f59e0b", Gangguan: "#dc2626", Simulasi: "#00a2e9" };

    const datasets = statuses.map(st => ({
        label: st,
        backgroundColor: colors[st],
        borderRadius: 6,
        data: districts.map(d =>
            activeLocations.filter(
                loc => String(loc.district || "").toLowerCase() === d.toLowerCase() &&
                    (loc.status === st || (st === "Simulasi" && !statuses.includes(loc.status)))
            ).length
        )
    }));

    const ctx = document.getElementById("summaryChart").getContext("2d");
    if (summaryChartInstance) summaryChartInstance.destroy();
    summaryChartInstance = new Chart(ctx, {
        type: "bar",
        data: { labels: districts, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: "bottom" } },
            scales: {
                x: { stacked: true },
                y: { stacked: true, beginAtZero: true, ticks: { stepSize: 1 } }
            }
        }
    });

    chartModal.classList.remove("hidden");
}

function setBasemap(mode) {
    isSatellite = mode === "satellite";
    document.querySelectorAll(".seg-btn").forEach(b => {
        b.classList.toggle("active", b.dataset.basemap === mode);
    });
    if (isSatellite) {
        map.removeLayer(lightLayer);
        satelliteLayer.addTo(map);
    } else {
        map.removeLayer(satelliteLayer);
        lightLayer.addTo(map);
    }
    renderLocations();
}

// ==================== EVENT LISTENERS ====================
document.querySelectorAll(".kpi-pill").forEach(btn => {
    btn.addEventListener("click", () => {
        document.querySelectorAll(".kpi-pill").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        activeStatus = btn.dataset.status;
        renderLocations();
    });
});

document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

document.querySelectorAll("#districtChips .chip").forEach(chip => {
    chip.addEventListener("click", () => {
        document.querySelectorAll("#districtChips .chip").forEach(c => c.classList.remove("active"));
        chip.classList.add("active");
        activeDistrict = chip.dataset.district;
        renderLocations();
    });
});

document.querySelectorAll(".seg-btn").forEach(btn => {
    btn.addEventListener("click", () => setBasemap(btn.dataset.basemap));
});

toggleFeeder.addEventListener("change", () => {
    tbFeederBtn.classList.toggle("active", toggleFeeder.checked);
    renderLocations();
});
toggleCluster.addEventListener("change", renderLocations);
togglePulse.addEventListener("change", renderLocations);
toggleTooltip.addEventListener("change", renderLocations);

if (rightHeaderToggle) {
    rightHeaderToggle.addEventListener("click", () => {
        const willExpand = rightSidebar.classList.contains("collapsed");
        setRightPanelExpanded(willExpand);
    });
}

document.getElementById("toggleLeftBtn").addEventListener("click", () => {
    if (window.innerWidth <= 960) {
        leftSidebar.classList.toggle("open");
        setRightPanelExpanded(false);
    } else {
        leftSidebar.classList.toggle("collapsed");
        setTimeout(() => map.invalidateSize(), 240);
    }
});

const toggleRightBtn = document.getElementById("toggleRightBtn");
if (toggleRightBtn) {
    toggleRightBtn.addEventListener("click", () => {
        const willExpand = rightSidebar.classList.contains("collapsed");
        setRightPanelExpanded(willExpand);
        leftSidebar.classList.remove("open");
    });
}

const closeRightBtn = document.getElementById("closeRightBtn");
if (closeRightBtn) {
    closeRightBtn.addEventListener("click", () => setRightPanelExpanded(false));
}

document.getElementById("tbSearchBtn").addEventListener("click", () => {
    leftSidebar.classList.remove("collapsed");
    leftSidebar.classList.add("open");
    switchTab("list");
    searchInput.focus();
});
document.getElementById("tbGpsBtn").addEventListener("click", locateUser);
document.getElementById("locateBtn").addEventListener("click", locateUser);
document.getElementById("tbHomeBtn").addEventListener("click", () => map.flyTo(DEFAULT_CENTER, DEFAULT_ZOOM));
document.getElementById("homeBtn").addEventListener("click", () => map.flyTo(DEFAULT_CENTER, DEFAULT_ZOOM));
document.getElementById("crosshairBtn").addEventListener("click", () => map.flyTo(DEFAULT_CENTER, DEFAULT_ZOOM));
document.getElementById("zoomInBtn").addEventListener("click", () => map.zoomIn());
document.getElementById("zoomOutBtn").addEventListener("click", () => map.zoomOut());

tbFeederBtn.addEventListener("click", () => {
    toggleFeeder.checked = !toggleFeeder.checked;
    tbFeederBtn.classList.toggle("active", toggleFeeder.checked);
    renderLocations();
});

document.getElementById("chartBtn").addEventListener("click", openSummaryChart);
document.getElementById("tbChartBtn").addEventListener("click", openSummaryChart);
document.getElementById("closeChartBtn").addEventListener("click", () => chartModal.classList.add("hidden"));
chartModal.addEventListener("click", e => {
    if (e.target === chartModal) chartModal.classList.add("hidden");
});

document.getElementById("legendToggle").addEventListener("click", () => {
    const body = document.getElementById("legendBody");
    const arrow = document.getElementById("legendArrow");
    const hidden = body.classList.toggle("hidden");
    arrow.textContent = hidden ? "▸" : "▾";
});

document.getElementById("copyCoordBtn").addEventListener("click", async () => {
    if (!selectedLocation) return;
    const text = `${selectedLocation.lat}, ${selectedLocation.lng}`;
    try {
        await navigator.clipboard.writeText(text);
        showToast(`Koordinat disalin: ${text}`);
    } catch {
        showToast("Gagal menyalin koordinat.");
    }
});

document.getElementById("shareLinkBtn").addEventListener("click", async () => {
    if (!selectedLocation) return;
    const url = new URL(window.location.href);
    url.searchParams.set("id", selectedLocation.id);
    try {
        await navigator.clipboard.writeText(url.toString());
        showToast("Link titik berhasil disalin!");
    } catch {
        showToast("Gagal menyalin link.");
    }
});

// Import Excel / CSV (Topbar), versi statis di browser (localStorage)
document.getElementById("uploadBtn").addEventListener("click", () => excelUpload.click());
excelUpload.addEventListener("change", async event => {
    const file = event.target.files[0];
    excelUpload.value = "";
    if (!file) return;
    if (typeof XLSX === "undefined") {
        alert("SheetJS (xlsx.full.min.js) belum dimuat.");
        return;
    }
    if (!confirm("Ganti SEMUA titik di browser ini dengan isi file ini?")) return;

    try {
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(new Uint8Array(buffer), { type: "array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });

        const parsed = rows
            .map((row, idx) => {
                const lat = parseFloat(getColumnValue(row, ["lat", "latitude", "latitude (y)", "lintang"]));
                const lng = parseFloat(getColumnValue(row, ["lng", "lon", "long", "longitude", "longitude (x)", "bujur"]));
                if (Number.isNaN(lat) || Number.isNaN(lng)) return null;

                return {
                    id: getColumnValue(row, ["id", "kode"], `LOC-${idx + 1}`),
                    name: getColumnValue(row, ["name", "nama", "nama key point", "nama_aset", "gardu"], `Titik ${idx + 1}`),
                    district: getColumnValue(row, ["district", "kabupaten", "wilayah", "ulp", "sheet_ulp"], "Pamekasan"),
                    category: getColumnValue(row, ["category", "kategori", "pengaman (ref)", "jenis"], "Lainnya"),
                    status: getColumnValue(row, ["status", "kondisi"], "Normal"),
                    description: getColumnValue(row, ["description", "deskripsi", "keterangan", "catatan"], "-"),
                    lat,
                    lng
                };
            })
            .filter(Boolean);

        if (parsed.length === 0) {
            alert("Tidak ada baris dengan koordinat lat/lng valid yang ditemukan.");
            return;
        }

        activeLocations = parsed;
        localStorage.setItem(LOCATIONS_STORAGE_KEY, JSON.stringify(activeLocations));
        if (uploadStatus) uploadStatus.textContent = `${parsed.length} titik dimuat dari ${file.name}`;
        updateKPIs();
        renderCategoryGrid();
        renderLocations();
        showToast(`${parsed.length} titik berhasil dimuat!`);
    } catch (err) {
        alert("Gagal membaca file: " + err.message);
    }
});

if (resetDataBtn) {
    resetDataBtn.addEventListener("click", () => {
        if (!confirm("Kembalikan daftar titik ke data bawaan awal?")) return;
        localStorage.removeItem(LOCATIONS_STORAGE_KEY);
        activeLocations = typeof locations !== "undefined" && Array.isArray(locations) ? [...locations] : [];
        if (uploadStatus) uploadStatus.textContent = "";
        updateKPIs();
        renderCategoryGrid();
        renderLocations();
        showToast("Data lokasi direset ke bawaan awal.");
    });
}

searchInput.addEventListener("input", renderLocations);

// Inisialisasi awal
updateKPIs();
renderCategoryGrid();
renderLocations();

const urlId = new URLSearchParams(window.location.search).get("id");
if (urlId) {
    const target = activeLocations.find(loc => String(loc.id) === String(urlId));
    if (target) {
        map.setView([target.lat, target.lng], 13);
        showLocation(target);
    }
}

// ==================== FIELD TAGGING & AUTO EXCEL IMPORTER ====================
(function () {
    const DATA_KEY = "pln_ulp_pmk_dataset_v2";
    const OVERRIDE_KEY = "pln_ulp_pmk_tagging_v2";

    const STATUS_COLOR = {
        "Normal": "#16a34a",
        "Pemeliharaan": "#d97706",
        "Gangguan": "#dc2626",
        "Belum Terpetakan": "#64748b",
    };

    const ASSET_REGEX = /^(KA\s*[O\d]{2,4}S?|KABETON\d+|LBS\b|LBSM\b|REC\b|PMCB\b|GH\s+\w+|MOTOREZ\b|MOT\s+\w+|CO\s+\w+|COB\s+\w+|PCT\b|DS\s+\w+)/i;
    const SKIP_WORDS = new Set([
        "NO", "SIMBOL", "KETERANGAN", "KAPASITAS", "TRAFO", "KODE JAR", "NAMA PENYULANG",
        "GARDU INDUK", "CUT OUT", "KUBIKEL", "PMCB(ON)", "PMCB(OFF)", "RECLOSER(ON)",
        "RECLOSER(OFF)", "GH (ON)", "GH (OFF)", "MOTOREZ(ON)", "MOTOREZ(OFF)", "LBS (ON)", "LBS (OFF)"
    ]);

    function esc(str) {
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function badgeClass(status) {
        if (status === "Normal") return "normal";
        if (status === "Pemeliharaan") return "pemeliharaan";
        if (status === "Gangguan") return "gangguan";
        return "unmapped";
    }

    function csvCell(v) {
        let s = String(v ?? "");
        if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = "'" + s;
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }

    function guessCategory(name) {
        const u = String(name || "").toUpperCase();
        if (/^KA\d{3}S?$/.test(u.replace(/\s+/g, ""))) return "Gardu Distribusi";
        if (u.startsWith("KABETON")) return "Gardu Pelanggan (KABETON)";
        if (u.startsWith("CO")) return "CO";
        if (u.startsWith("LBS") || u.startsWith("LBSM")) return "LBS";
        if (u.startsWith("REC")) return "REC";
        if (u.startsWith("PMCB")) return "PMCB";
        if (u.startsWith("GH ")) return "GH";
        if (u.startsWith("MOT")) return "Motorez";
        if (u.startsWith("PCT")) return "PCT";
        if (u.startsWith("DS ")) return "DS";
        return "Lainnya";
    }

    function findCol(headers, keywords) {
        return headers.findIndex((h) => keywords.some((k) => h.toLowerCase().includes(k)));
    }

    function loadJson(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key) || "null") ?? fallback; }
        catch { return fallback; }
    }

    function saveJson(key, val) {
        localStorage.setItem(key, JSON.stringify(val));
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
    }

    function isMapped(a) {
        return a.lat !== "" && a.lng !== "" && !Number.isNaN(Number(a.lat)) && !Number.isNaN(Number(a.lng));
    }

    function normalizeDataset(list) {
        return list.map((a, idx) => ({
            id: a.id || `IMP-${String(idx + 1).padStart(4, "0")}`,
            nama_aset: String(a.nama_aset || "").trim(),
            kategori: a.kategori || guessCategory(a.nama_aset),
            penyulang: a.penyulang || "-",
            sumber_trafo: a.sumber_trafo || "",
            kapasitas: a.kapasitas || "",
            saklar_sld: a.saklar_sld || "",
            lat: a.lat !== undefined && a.lat !== null ? String(a.lat).trim() : "",
            lng: a.lng !== undefined && a.lng !== null ? String(a.lng).trim() : "",
            status: (!a.status || a.status === "Belum Dicek") ? "Normal" : a.status,
            catatan: a.catatan || "",
            ulp: String(a.ulp || ""),
            cek_koordinat: String(a.cek_koordinat || ""),
            merk: String(a.merk || ""),
            no_jtm: String(a.no_jtm || a.merk || ""),
            kd_pln: String(a.kd_pln || ""),
            tipe: String(a.tipe || ""),
            nc_no: ["NC", "NO"].includes(String(a.nc_no).toUpperCase()) ? String(a.nc_no).toUpperCase() : "",
            setting: String(a.setting || ""),
            posisi_kini: ["NC", "NO"].includes(a.posisi_kini) ? a.posisi_kini : "",
            posisi_waktu: a.posisi_waktu || "",
            posisi_oleh: a.posisi_oleh || "",
            tgl_inspeksi: /^\d{4}-\d{2}-\d{2}$/.test(a.tgl_inspeksi) ? a.tgl_inspeksi : "",
            updated_at: a.updated_at || "",
            updated_by: a.updated_by || "",
        }));
    }

    function detectTableHeaderRow(rows) {
        for (let r = 0; r < Math.min(rows.length, 10); r++) {
            const cells = (rows[r] || []).map((c) => String(c || "").trim());
            const nonEmpty = cells.filter((c) => c !== "");
            if (nonEmpty.length >= 2) {
                const idxName = findCol(cells, ["nama", "aset", "gardu", "kode", "name", "id_aset"]);
                if (idxName !== -1 && nonEmpty.length >= 2) {
                    return { rowIndex: r, headers: cells };
                }
            }
        }
        return null;
    }

    function parseSldSheet(rows, sheetName) {
        const out = [];
        const seen = new Set();
        rows.forEach((row) => {
            (row || []).forEach((cell) => {
                if (cell == null) return;
                let txt = String(cell).replace(/\s+/g, " ").trim();
                if (!txt) return;
                const up = txt.toUpperCase();
                if (SKIP_WORDS.has(up) || up.startsWith("PENY.") || up.startsWith("ULP ")) return;
                if (!ASSET_REGEX.test(up)) return;
                if (up === "KAO67") txt = "KA067";
                const key = `${sheetName}|${txt.toUpperCase()}`;
                if (seen.has(key)) return;
                seen.add(key);
                out.push({
                    nama_aset: txt,
                    kategori: guessCategory(txt),
                    penyulang: sheetName,
                    lat: "",
                    lng: "",
                    status: "Belum Terpetakan",
                    catatan: "",
                });
            });
        });
        return out;
    }

    window.initFieldTagging = function (leafletMap, containerId = "fieldPanel") {
        const container = document.getElementById(containerId);
        if (!container || !leafletMap) return;

        const defaultBase = Array.isArray(window.SERVER_ASSETS) ? window.SERVER_ASSETS : [];
        let assets = normalizeDataset(loadJson(DATA_KEY, defaultBase));

        const markerLayer = L.layerGroup().addTo(leafletMap);
        const markers = new Map();
        let selectedId = null;
        let pickMode = false;
        let pendingWorkbook = null;

        container.innerHTML = `
            <div class="ft-wrap">
                <div class="ft-import-box">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                        <b style="font-size:12px">Import Excel / CSV (Otomatis)</b>
                        <button class="ft-btn danger" id="ftResetData" style="padding:3px 7px;font-size:10px">Reset</button>
                    </div>
                    <input type="file" id="ftFileInput" accept=".xlsx,.xls,.csv" style="font-size:11px" />
                    <div style="font-size:10px;color:#475569">Mendukung CSV DATABASE_UP3_KOORDINAT_FINAL_JTM_PLN &amp; diagram SLD.</div>
                </div>

                <button class="ft-btn secondary" id="ftAutoKeypoint">
                    Auto-Sebar Estimasi (Ikut Keypoint)
                </button>

                <div id="ftMappingWrap" style="display:none"></div>

                <div class="ft-stats" id="ftStats"></div>

                <input id="ftSearch" class="ft-input" placeholder="Cari Nama / NO JTM / KD PLN / CO / LBS..." />
                <div class="ft-row">
                    <select id="ftFeeder" class="ft-select" style="flex:1"></select>
                    <select id="ftFilter" class="ft-select" style="flex:1">
                        <option value="">Semua Status</option>
                        <option value="Belum Terpetakan">Belum Terpetakan</option>
                        <option value="TERPETAKAN">Sudah Terpetakan</option>
                        <option value="Normal">Normal</option>
                        <option value="Pemeliharaan">Pemeliharaan</option>
                        <option value="Gangguan">Gangguan</option>
                    </select>
                </div>

                <div class="ft-list" id="ftList"></div>

                <div class="ft-card" id="ftDetail">
                    <div style="color:#64748b">Import file CSV/Excel atau pilih aset di daftar untuk melihat detail &amp; tagging GPS.</div>
                </div>

                <div class="ft-row">
                    <button class="ft-btn" id="ftExportCsv" style="flex:1">Export CSV</button>
                    <button class="ft-btn secondary" id="ftExportXlsx" style="flex:1">Export Excel</button>
                    <button class="ft-btn secondary" id="ftExportJson">Backup</button>
                </div>
                <div class="ft-msg" id="ftMsg"></div>
            </div>
        `;

        const el = (id) => document.getElementById(id);
        const setMsg = (txt) => { el("ftMsg").textContent = txt; };

        function rebuildMarkersAndFilters() {
            markerLayer.clearLayers();
            markers.clear();
            assets.forEach(upsertMarker);

            const prevFeeder = el("ftFeeder").value;
            const feeders = [...new Set(assets.map((a) => a.penyulang))].sort();
            el("ftFeeder").innerHTML =
                `<option value="">Semua Penyulang (${feeders.length})</option>` +
                feeders.map((f) => `<option value="${esc(f)}" ${f === prevFeeder ? "selected" : ""}>${esc(f)}</option>`).join("");

            renderList();
            renderDetail();
        }

        function upsertMarker(a) {
            if (markers.has(a.id)) {
                markerLayer.removeLayer(markers.get(a.id));
                markers.delete(a.id);
            }
            if (!isMapped(a)) return;
            const color = STATUS_COLOR[a.status] || "#0f766e";
            const svUrl = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${Number(a.lat)},${Number(a.lng)}`;
            const mk = L.circleMarker([Number(a.lat), Number(a.lng)], {
                radius: 7, fillColor: color, color: "#fff", weight: 2, fillOpacity: 0.9,
            }).bindPopup(
                `<b>${esc(a.nama_aset)}</b><br>${esc(a.kategori)} &bull; ${esc(a.penyulang)}<br>` +
                `Status: <b>${esc(a.status)}</b><br>` +
                `No JTM: ${esc(a.no_jtm || "-")} ${esc(a.tipe)}<br>` +
                `KD PLN: ${esc(a.kd_pln || "-")}<br>` +
                `Posisi saat ini: <b>${esc(a.posisi_kini || "-")}</b> (normal: ${esc(a.nc_no || "-")})<br>${esc(a.catatan || "")}` +
                `<br><a href="${svUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:6px;font-weight:600;">👁 Lihat Street View</a>`
            );
            mk.on("click", () => selectAsset(a.id, false));
            mk.addTo(markerLayer);
            markers.set(a.id, mk);
        }

        function applyImportedData(newList, label) {
            if (!confirm(`Ganti SEMUA aset di browser dengan ${newList.length} aset dari file?`)) return;
            assets = normalizeDataset(newList);
            saveJson(DATA_KEY, assets);
            selectedId = null;
            pickMode = false;
            el("ftMappingWrap").style.display = "none";
            rebuildMarkersAndFilters();
            setMsg(`Tersimpan di browser: ${assets.length} aset (${label}).`);
        }

        function parseKeyPoints(wb) {
            const all = wb.SheetNames.flatMap((sn) =>
                XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: "", raw: false })
            ).filter((r) => {
                const keys = Object.keys(r).map((k) => k.trim().toUpperCase());
                return keys.includes("NAMA KEY POINT") && keys.includes("LATITUDE (Y)");
            });

            const getVal = (r, name) => {
                const found = Object.keys(r).find((k) => k.trim().toUpperCase() === name.toUpperCase());
                return found !== undefined ? String(r[found] ?? "").trim() : "";
            };

            const pos = (r) => `${getVal(r, "LATITUDE (Y)")},${getVal(r, "LONGITUDE (X)")}`;
            const count = {};
            all.forEach((r) => { count[pos(r)] = (count[pos(r)] || 0) + 1; });

            return all.map((r) => {
                const ket = getVal(r, "KETERANGAN").toUpperCase();
                const jenisRef = getVal(r, "PENGAMAN (REF)");
                const jenisSheet = getVal(r, "JENIS");
                const statusMatch = getVal(r, "STATUS MATCH");
                const almtRef = getVal(r, "ALMT_AMAN (REF)");
                const unitRef = getVal(r, "UNIT (REF)");
                const warn = [];

                if (!["T1_EXACT_UNIT_JENIS", "MANUAL_VERIFIED", ""].includes(statusMatch)) {
                    warn.push(`hasil pencocokan belum pasti (ref: ${almtRef}, ${jenisRef}, ${unitRef})`);
                }
                if (count[pos(r)] > 1) {
                    warn.push("titik yang sama dipakai aset lain");
                }

                // Prioritaskan PENGAMAN (REF) agar CO tidak salah jadi LBS
                const kategoriAsli = jenisRef || jenisSheet || guessCategory(getVal(r, "NAMA KEY POINT"));
                const catatanExtra = [];
                if (ket && !["NC", "NO"].includes(ket)) catatanExtra.push(`Keterangan: ${ket}`);
                if (jenisRef && jenisSheet && jenisRef.toUpperCase() !== jenisSheet.toUpperCase()) {
                    catatanExtra.push(`Jenis Excel: ${jenisSheet}`);
                }

                return {
                    nama_aset: getVal(r, "NAMA KEY POINT"),
                    kategori: kategoriAsli,
                    penyulang: getVal(r, "PENYULANG") || "-",
                    ulp: getVal(r, "ULP") || getVal(r, "SHEET_ULP"),
                    setting: getVal(r, "SETTING"),
                    lat: getVal(r, "LATITUDE (Y)"),
                    lng: getVal(r, "LONGITUDE (X)"),
                    no_jtm: getVal(r, "NO_JTM") || getVal(r, "NO JTM") || getVal(r, "NO. JTM"),
                    kd_pln: getVal(r, "KD_PLN") || getVal(r, "KD PLN") || getVal(r, "KODE PLN"),
                    nc_no: ["NC", "NO"].includes(ket) ? ket : "",
                    catatan: catatanExtra.join(" | "),
                    cek_koordinat: warn.join("; "),
                    status: "Normal",
                };
            });
        }

        function showColumnMapping(wb, sheetName, headerInfo) {
            pendingWorkbook = { wb, sheetName, headerInfo };
            const { headers } = headerInfo;
            const opts = (selectedIdx) =>
                `<option value="-1">-- Tidak dipakai --</option>` +
                headers
                    .map((h, i) => `<option value="${i}" ${i === selectedIdx ? "selected" : ""}>${esc(h || `Kolom ${i + 1}`)}</option>`)
                    .join("");

            const gName = findCol(headers, ["nama", "aset", "gardu", "kode", "name"]);
            const gFeed = findCol(headers, ["penyulang", "feeder"]);
            const gKat = findCol(headers, ["pengaman (ref)", "pengaman", "kategori", "jenis", "tipe", "type"]);
            const gLat = findCol(headers, ["lat", "lintang"]);
            const gLng = findCol(headers, ["lng", "lon", "long", "bujur"]);
            const gStat = findCol(headers, ["status", "kondisi"]);
            const gNote = findCol(headers, ["catatan", "ket", "note"]);

            const wrap = el("ftMappingWrap");
            wrap.style.display = "block";
            wrap.innerHTML = `
                <div class="ft-map-box">
                    <div style="font-size:12px"><b>Cocokkan Kolom Tabel</b> <span style="color:#475569">(${esc(sheetName)})</span></div>
                    <div class="ft-map-grid">
                        <label>Nama Aset *<select id="mapName" class="ft-select">${opts(gName)}</select></label>
                        <label>Penyulang<select id="mapFeed" class="ft-select">${opts(gFeed)}</select></label>
                        <label>Kategori<select id="mapKat" class="ft-select">${opts(gKat)}</select></label>
                        <label>Status<select id="mapStat" class="ft-select">${opts(gStat)}</select></label>
                        <label>Latitude<select id="mapLat" class="ft-select">${opts(gLat)}</select></label>
                        <label>Longitude<select id="mapLng" class="ft-select">${opts(gLng)}</select></label>
                    </div>
                    <label style="display:flex;flex-direction:column;gap:2px;font-size:11px;font-weight:600">
                        Catatan<select id="mapNote" class="ft-select">${opts(gNote)}</select>
                    </label>
                    <div class="ft-row">
                        <button class="ft-btn" id="btnApplyMap" style="flex:1">Terapkan &amp; Muat Data</button>
                        <button class="ft-btn secondary" id="btnForceSld">Paksa Mode SLD</button>
                    </div>
                </div>
            `;

            el("btnApplyMap").addEventListener("click", () => {
                const iName = Number(el("mapName").value);
                if (iName < 0) {
                    setMsg("Kolom Nama Aset wajib dipilih.");
                    return;
                }
                const iFeed = Number(el("mapFeed").value);
                const iKat = Number(el("mapKat").value);
                const iLat = Number(el("mapLat").value);
                const iLng = Number(el("mapLng").value);
                const iStat = Number(el("mapStat").value);
                const iNote = Number(el("mapNote").value);

                const ws = pendingWorkbook.wb.Sheets[pendingWorkbook.sheetName];
                const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
                const out = [];
                for (let r = pendingWorkbook.headerInfo.rowIndex + 1; r < rows.length; r++) {
                    const row = rows[r] || [];
                    const nama = String(row[iName] || "").trim();
                    if (!nama) continue;
                    const lat = iLat >= 0 && row[iLat] != null ? String(row[iLat]).trim() : "";
                    const lng = iLng >= 0 && row[iLng] != null ? String(row[iLng]).trim() : "";
                    const hasCoord = lat !== "" && lng !== "" && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng));
                    const col = (...names) => {
                        const i = pendingWorkbook.headerInfo.headers.findIndex(h => names.includes(h.toLowerCase()));
                        const v = i < 0 ? "" : row[i];
                        return v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim();
                    };
                    const posisi = col("nc_no", "nc/no", "posisi") || col("keterangan");
                    out.push({
                        no_jtm: col("no_jtm", "no jtm", "no. jtm", "merk", "merek"),
                        kd_pln: col("kd_pln", "kd pln", "kode pln"),
                        tipe: col("tipe_alat", "tipe alat", "model"),
                        nc_no: posisi,
                        setting: col("setting"),
                        tgl_inspeksi: col("tgl_inspeksi", "tanggal inspeksi"),
                        nama_aset: nama,
                        penyulang: iFeed >= 0 && row[iFeed] ? String(row[iFeed]).trim() : pendingWorkbook.sheetName,
                        kategori: iKat >= 0 && row[iKat] ? String(row[iKat]).trim() : guessCategory(nama),
                        lat: hasCoord ? lat : "",
                        lng: hasCoord ? lng : "",
                        status: iStat >= 0 && row[iStat] ? String(row[iStat]).trim() : (hasCoord ? "Normal" : "Belum Terpetakan"),
                        catatan: iNote >= 0 && row[iNote] ? String(row[iNote]).trim() : "",
                    });
                }
                applyImportedData(out, `Mode Tabel: ${pendingWorkbook.sheetName}`);
            });

            el("btnForceSld").addEventListener("click", () => {
                const sldAssets = [];
                pendingWorkbook.wb.SheetNames.forEach((sn) => {
                    if (sn.toUpperCase() === "TOTAL") return;
                    const rows = XLSX.utils.sheet_to_json(pendingWorkbook.wb.Sheets[sn], { header: 1, defval: "" });
                    sldAssets.push(...parseSldSheet(rows, sn));
                });
                applyImportedData(sldAssets, `Mode SLD: ${pendingWorkbook.wb.SheetNames.length} sheet`);
            });
        }

        el("ftFileInput").addEventListener("change", (ev) => {
            const file = ev.target.files?.[0];
            if (!file) return;
            if (typeof XLSX === "undefined") {
                setMsg("SheetJS (xlsx.full.min.js) belum dimuat di index.html.");
                return;
            }
            setMsg(`Membaca ${file.name}...`);
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const wb = XLSX.read(new Uint8Array(e.target.result), { type: "array", cellDates: true, raw: /\.csv$/i.test(file.name) });
                    const firstSheet = wb.SheetNames.find((s) => s.toUpperCase() !== "TOTAL") || wb.SheetNames[0];
                    const firstRows = XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { header: 1, defval: "" });
                    const keyPoints = parseKeyPoints(wb);
                    if (keyPoints.length) {
                        applyImportedData(keyPoints, file.name);
                        return;
                    }
                    const tableInfo = detectTableHeaderRow(firstRows);

                    if (tableInfo) {
                        showColumnMapping(wb, firstSheet, tableInfo);
                        setMsg("File terdeteksi sebagai tabel. Periksa mapping kolom lalu klik Terapkan.");
                    } else {
                        const sldAssets = [];
                        wb.SheetNames.forEach((sn) => {
                            if (sn.toUpperCase() === "TOTAL") return;
                            const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: "" });
                            sldAssets.push(...parseSldSheet(rows, sn));
                        });
                        applyImportedData(sldAssets, `Mode SLD otomatis: ${file.name}`);
                    }
                } catch (err) {
                    setMsg("Gagal membaca Excel: " + err.message);
                } finally {
                    ev.target.value = "";
                }
            };
            reader.readAsArrayBuffer(file);
        });

        el("ftResetData").addEventListener("click", () => {
            if (!confirm("Hapus data import & tagging yang tersimpan di browser ini?")) return;
            localStorage.removeItem(DATA_KEY);
            localStorage.removeItem(OVERRIDE_KEY);
            assets = normalizeDataset(defaultBase);
            selectedId = null;
            pickMode = false;
            el("ftMappingWrap").style.display = "none";
            rebuildMarkersAndFilters();
            setMsg("Data direset ke bawaan awal.");
        });

        function persistAsset(a) {
            const now = new Date().toLocaleString("id-ID");
            const currentUser = sessionStorage.getItem("username") || sessionStorage.getItem("role") || "lokal";
            a.updated_at = now;
            a.updated_by = currentUser;
            saveJson(DATA_KEY, assets);
            upsertMarker(a);
            renderList();
            renderDetail();
            showToast("Tersimpan di browser.");
        }

        function renderStats() {
            const mapped = assets.filter(isMapped).length;
            el("ftStats").innerHTML = `
                <span>Total: <b>${assets.length}</b></span>
                <span>Terpetakan: <b>${mapped}</b></span>
                <span>Belum: <b>${assets.length - mapped}</b></span>
            `;
        }

        function getFiltered() {
            const q = el("ftSearch").value.trim().toUpperCase();
            const fd = el("ftFeeder").value;
            const st = el("ftFilter").value;
            return assets.filter((a) => {
                if (fd && a.penyulang !== fd) return false;
                if (st === "TERPETAKAN" && !isMapped(a)) return false;
                if (st && st !== "TERPETAKAN" && a.status !== st) return false;
                if (q && !(
                    a.nama_aset.toUpperCase().includes(q) ||
                    a.id.toUpperCase().includes(q) ||
                    a.kategori.toUpperCase().includes(q) ||
                    a.penyulang.toUpperCase().includes(q) ||
                    a.ulp.toUpperCase().includes(q) ||
                    a.no_jtm.toUpperCase().includes(q) ||
                    a.kd_pln.toUpperCase().includes(q)
                )) {
                    return false;
                }
                return true;
            });
        }

        function renderList() {
            renderStats();
            const filtered = getFiltered();
            const shown = filtered.slice(0, 150);
            el("ftList").innerHTML =
                shown.map((a) => `
                    <div class="ft-item ${a.id === selectedId ? "selected" : ""}" data-id="${esc(a.id)}">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                            <b>${esc(a.nama_aset)}</b>
                            <span class="ft-badge ${badgeClass(a.status)}">${esc(a.status)}</span>
                        </div>
                        <div style="font-size:11px;color:#475569">
                            ${a.cek_koordinat ? "⚠ " : ""}${esc(a.ulp)} &bull; ${esc(a.penyulang)} &bull; ${esc(a.kategori)}${a.kapasitas ? " &bull; " + esc(a.kapasitas) : ""}
                        </div>
                    </div>
                `).join("") +
                (filtered.length > 150
                    ? `<div style="padding:6px 10px;font-size:11px;color:#64748b">Menampilkan 150 dari ${filtered.length} hasil. Persempit dengan pencarian/filter.</div>`
                    : "");

            el("ftList").querySelectorAll(".ft-item").forEach((node) => {
                node.addEventListener("click", () => selectAsset(node.dataset.id, true));
            });
        }

        function selectAsset(id, panTo) {
            selectedId = id;
            pickMode = false;
            const a = assets.find((x) => x.id === id);
            if (panTo && a && isMapped(a)) {
                leafletMap.setView([Number(a.lat), Number(a.lng)], 17);
                markers.get(a.id)?.openPopup();
            }
            renderList();
            renderDetail();
        }

        function renderDetail() {
            const a = assets.find((x) => x.id === selectedId);
            if (!a) {
                el("ftDetail").innerHTML = `<div style="color:#64748b">Pilih aset di daftar untuk tagging koordinat &amp; update status.</div>`;
                return;
            }
            const isAdmin = sessionStorage.getItem("role") === "admin";
            el("ftDetail").innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center">
                    <b>${esc(a.nama_aset)}</b>
                    <span style="font-size:11px;color:#64748b">${esc(a.id)}</span>
                </div>
                <div style="font-size:11px;color:#475569">
                    ${esc(a.penyulang)}${a.sumber_trafo ? " &bull; " + esc(a.sumber_trafo) : ""}${a.saklar_sld ? " &bull; " + esc(a.saklar_sld) : ""}
                </div>
                <table style="width:100%;font-size:12px;border-collapse:collapse">
                    ${[["Jenis / Pengaman", a.kategori], ["Penyulang", a.penyulang], ["ULP", a.ulp], ["No JTM", a.no_jtm], ["KD PLN", a.kd_pln], ["Keterangan (posisi normal)", a.nc_no], ["Setting", a.setting], ["Latitude (Y)", a.lat], ["Longitude (X)", a.lng]]
                        .map(([k, v]) => `<tr><td style="color:#64748b;padding:3px 0;border-bottom:1px solid #e2e8f0">${k}</td><td style="text-align:right;border-bottom:1px solid #e2e8f0"><b>${esc(v || "-")}</b></td></tr>`).join("")}
                </table>
                ${a.cek_koordinat ? `<div style="font-size:11px;background:#fef3c7;color:#92400e;padding:6px;border-radius:6px">⚠ Koordinat perlu dicek: ${esc(a.cek_koordinat)}</div>` : ""}
                <div class="ft-row">
                    <button class="ft-btn" id="btnGpsNow" style="flex:1">Ambil Koordinat GPS</button>
                    <button class="ft-btn secondary ${pickMode ? "active" : ""}" id="btnPickMap" style="flex:1">
                        ${pickMode ? "Klik Titik di Peta..." : "Pilih di Peta"}
                    </button>
                </div>
                <div class="ft-row">
                    <input id="inLat" class="ft-input" style="flex:1" placeholder="Latitude (-7.15...)" value="${esc(a.lat)}" />
                    <input id="inLng" class="ft-input" style="flex:1" placeholder="Longitude (113.48...)" value="${esc(a.lng)}" />
                </div>
                <select id="inStatus" class="ft-select">
                    ${["Belum Dicek", "Belum Terpetakan", "Normal", "Pemeliharaan", "Gangguan"].map(
                        (s) => `<option value="${s}" ${a.status === s ? "selected" : ""}>${s}</option>`
                    ).join("")}
                </select>
                <label>No JTM<input id="inNoJtm" class="ft-input" value="${esc(a.no_jtm)}" /></label>
                <label>KD PLN<input id="inKdPln" class="ft-input" value="${esc(a.kd_pln)}" /></label>
                <label>Tipe<input id="inTipe" class="ft-input" value="${esc(a.tipe)}" /></label>
                <label>Posisi saat ini<select id="inKini" class="ft-select">
                    ${["", "NC", "NO"].map(v => `<option value="${v}" ${a.posisi_kini === v ? "selected" : ""}>${v || "Belum diisi"}</option>`).join("")}
                </select></label>
                ${a.posisi_waktu ? `<small>Posisi diubah ${esc(a.posisi_waktu)} oleh ${esc(a.posisi_oleh)}</small>` : ""}
                ${a.posisi_kini && a.nc_no && a.posisi_kini !== a.nc_no ? `<b style="color:#dc2626">⚠ Tidak sesuai posisi normal</b>` : ""}
                <label>Posisi normal<select id="inNcNo" class="ft-select" ${isAdmin ? "" : "disabled"}>
                    ${["", "NC", "NO"].map(v => `<option value="${v}" ${a.nc_no === v ? "selected" : ""}>${v || "Belum diisi"}</option>`).join("")}
                </select></label>
                <label>Setting<input id="inSetting" class="ft-input" value="${esc(a.setting)}" ${isAdmin ? "" : "readonly"} /></label>
                <label>Inspeksi terakhir<input id="inTgl" type="date" class="ft-input" value="${esc(a.tgl_inspeksi)}" /></label>
                ${isMapped(a) ? `<a class="btn-gmaps" target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/search/?api=1&query=${Number(a.lat)},${Number(a.lng)}">📍 Arahkan di Google Maps</a><a class="btn-gmaps" target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${Number(a.lat)},${Number(a.lng)}">👁 Lihat Street View</a>` : ""}
                <textarea id="inNote" class="ft-textarea" rows="2" placeholder="Catatan lapangan...">${esc(a.catatan)}</textarea>
                <button class="ft-btn warn" id="btnSaveAsset">Simpan Perubahan</button>
                ${a.updated_at ? `<div style="font-size:10px;color:#64748b">Terakhir diubah: ${esc(a.updated_at)} oleh ${esc(a.updated_by)}</div>` : ""}
            `;

            el("btnGpsNow").addEventListener("click", () => {
                if (!navigator.geolocation) {
                    setMsg("Browser tidak mendukung Geolocation.");
                    return;
                }
                setMsg("Mengambil posisi GPS perangkat...");
                navigator.geolocation.getCurrentPosition(
                    (pos) => {
                        const lat = pos.coords.latitude.toFixed(6);
                        const lng = pos.coords.longitude.toFixed(6);
                        a.lat = lat;
                        a.lng = lng;
                        if (a.status === "Belum Terpetakan") a.status = "Normal";
                        persistAsset(a);
                        leafletMap.setView([Number(lat), Number(lng)], 17);
                        setMsg(`GPS tersimpan (${lat}, ${lng}, akurasi ~${Math.round(pos.coords.accuracy)} m).`);
                    },
                    (err) => setMsg(`Gagal ambil GPS: ${err.message}`),
                    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
                );
            });

            el("btnPickMap").addEventListener("click", () => {
                pickMode = !pickMode;
                setMsg(pickMode ? "Silakan klik lokasi aset langsung pada peta." : "Mode pilih titik dibatalkan.");
                renderDetail();
            });

            el("btnSaveAsset").addEventListener("click", () => {
                a.lat = el("inLat").value.trim();
                a.lng = el("inLng").value.trim();
                a.status = el("inStatus").value;
                a.catatan = el("inNote").value.trim();
                a.no_jtm = el("inNoJtm").value.trim();
                a.kd_pln = el("inKdPln").value.trim();
                a.merk = a.no_jtm;
                a.tipe = el("inTipe").value.trim();
                if (isAdmin) {
                    a.nc_no = el("inNcNo").value;
                    a.setting = el("inSetting").value.trim();
                }
                const kini = el("inKini").value;
                if (kini !== a.posisi_kini && !confirm(`Ubah posisi ${a.nama_aset} menjadi ${kini || "kosong"}? Pastikan sudah sesuai kondisi lapangan.`)) return;
                if (kini !== a.posisi_kini) {
                    a.posisi_kini = kini;
                    a.posisi_waktu = new Date().toLocaleString("id-ID");
                    a.posisi_oleh = sessionStorage.getItem("username") || sessionStorage.getItem("role") || "lokal";
                }
                a.tgl_inspeksi = el("inTgl").value;
                if (isMapped(a) && a.status === "Belum Terpetakan") a.status = "Normal";
                persistAsset(a);
                if (isMapped(a)) leafletMap.setView([Number(a.lat), Number(a.lng)], Math.max(leafletMap.getZoom(), 16));
                setMsg(`Perubahan ${a.nama_aset} tersimpan.`);
            });
        }

        leafletMap.on("click", (e) => {
            if (!pickMode || !selectedId) return;
            const a = assets.find((x) => x.id === selectedId);
            if (!a) return;
            a.lat = e.latlng.lat.toFixed(6);
            a.lng = e.latlng.lng.toFixed(6);
            if (a.status === "Belum Terpetakan") a.status = "Normal";
            pickMode = false;
            persistAsset(a);
            setMsg(`Koordinat ${a.nama_aset} diisi dari peta (${a.lat}, ${a.lng}).`);
        });

        el("ftAutoKeypoint").addEventListener("click", () => {
            const unmapped = assets.filter((a) => !isMapped(a));
            if (unmapped.length === 0) {
                setMsg("Semua aset sudah memiliki koordinat.");
                return;
            }

            // Pusat aman daratan Pamekasan
            const CENTER_LAT = -7.1565;
            const CENTER_LNG = 113.4745;

            // Anchor perkiraan daratan per nama penyulang / wilayah di Pamekasan
            const FEEDER_ANCHORS = {
                PROPPO: [-7.1415, 113.4180],
                TLANAKAN: [-7.1860, 113.4520],
                PADEMAWU: [-7.1725, 113.5240],
                GALIS: [-7.1520, 113.5620],
                LARANGAN: [-7.1150, 113.5350],
                KADUR: [-7.0820, 113.5120],
                PALENGAAN: [-7.0810, 113.4380],
                PEGANTENAN: [-7.0520, 113.4750],
                PAKONG: [-7.0320, 113.5450],
                WARU: [-6.9680, 113.5450],
                BATU: [-6.9720, 113.4650],
                PASEAN: [-6.9350, 113.5820],
                KOTA: [-7.1580, 113.4780],
                JOKOTOLE: [-7.1610, 113.4880],
                TRUNOJOYO: [-7.1650, 113.4710],
                STADION: [-7.1500, 113.4750],
                BUGIH: [-7.1480, 113.4830],
                KOLPAJUNG: [-7.1430, 113.4920],
                LAWANGAN: [-7.1710, 113.4890],
                BUNDER: [-7.1780, 113.4790],
            };

            const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
            const clampPamekasan = (lat, lng) => [
                clamp(lat, -7.2050, -6.9300),
                clamp(lng, 113.3850, 113.6100),
            ];

            const findAnchor = (feederName, fIdx, totalFeeders) => {
                const up = String(feederName || "").toUpperCase();
                for (const [key, coords] of Object.entries(FEEDER_ANCHORS)) {
                    if (up.includes(key)) return coords;
                }
                const angle = (2 * Math.PI * fIdx) / Math.max(totalFeeders, 1);
                const rawLat = CENTER_LAT + Math.sin(angle) * 0.032;
                const rawLng = CENTER_LNG + Math.cos(angle) * 0.032;
                return clampPamekasan(rawLat, rawLng);
            };

            const isKeypoint = (a) => {
                const k = String(a.kategori || "").toUpperCase();
                return (
                    k.includes("RECLOSER") ||
                    k.includes("REC") ||
                    k.includes("LBS") ||
                    k.includes("PMCB") ||
                    k.includes("GH") ||
                    k.includes("MOTOREZ")
                );
            };

            const byFeeder = {};
            assets.forEach((a) => {
                const fd = a.penyulang || "UMUM";
                if (!byFeeder[fd]) byFeeder[fd] = [];
                byFeeder[fd].push(a);
            });

            const feederNames = Object.keys(byFeeder).sort();
            let updated = 0;

            feederNames.forEach((fd, fIdx) => {
                const [baseLat, baseLng] = findAnchor(fd, fIdx, feederNames.length);
                const list = byFeeder[fd];

                const keypoints = list.filter(isKeypoint);
                const others = list.filter((a) => !isKeypoint(a));

                const anchors = [];
                keypoints.forEach((a, i) => {
                    const subAngle = (2 * Math.PI * i) / Math.max(keypoints.length, 1);
                    const dist = 0.004 + (i % 4) * 0.003;
                    const [lat, lng] = clampPamekasan(
                        baseLat + Math.sin(subAngle) * dist,
                        baseLng + Math.cos(subAngle) * dist
                    );
                    anchors.push([lat, lng]);

                    if (!isMapped(a)) {
                        a.lat = lat.toFixed(6);
                        a.lng = lng.toFixed(6);
                        a.status = "Normal";
                        a.catatan = (a.catatan ? a.catatan + " | " : "") + "Estimasi keypoint daratan (simulasi)";
                        updated++;
                    }
                });

                if (anchors.length === 0) {
                    anchors.push([baseLat, baseLng]);
                }

                others.forEach((a, i) => {
                    if (isMapped(a)) return;
                    const anchor = anchors[i % anchors.length];
                    const subAngle = 2.39996 * i;
                    const radius = 0.0015 + (i % 6) * 0.0010;
                    const [lat, lng] = clampPamekasan(
                        anchor[0] + Math.sin(subAngle) * radius,
                        anchor[1] + Math.cos(subAngle) * radius
                    );

                    a.lat = lat.toFixed(6);
                    a.lng = lng.toFixed(6);
                    a.status = "Normal";
                    a.catatan = (a.catatan ? a.catatan + " | " : "") + "Estimasi dekat keypoint (simulasi)";
                    updated++;
                });
            });

            saveJson(DATA_KEY, assets);
            rebuildMarkersAndFilters();
            leafletMap.setView([CENTER_LAT, CENTER_LNG], 11);
            setMsg(`Berhasil menebar ${updated} aset estimasi di daratan Pamekasan.`);
        });

        el("ftExportCsv").addEventListener("click", () => {
            const cols = ["id", "nama_aset", "kategori", "penyulang", "ulp", "no_jtm", "kd_pln", "sumber_trafo", "kapasitas", "saklar_sld", "lat", "lng", "status", "catatan", "updated_at"];
            const lines = [cols.join(","), ...assets.map((a) => cols.map((c) => csvCell(a[c])).join(","))];
            downloadBlob(new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" }), "Hasil_Tagging_ULP.csv");
            setMsg("CSV berhasil diunduh.");
        });

        el("ftExportXlsx").addEventListener("click", () => {
            if (typeof XLSX === "undefined") {
                setMsg("SheetJS (xlsx.full.min.js) belum dimuat.");
                return;
            }
            const ws = XLSX.utils.json_to_sheet(assets);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "HASIL_TAGGING");
            XLSX.writeFile(wb, "Hasil_Tagging_ULP.xlsx");
            setMsg("Excel (.xlsx) berhasil diunduh.");
        });

        el("ftExportJson").addEventListener("click", () => {
            downloadBlob(new Blob([JSON.stringify(assets, null, 2)], { type: "application/json" }), "backup_tagging.json");
            setMsg("Backup JSON berhasil diunduh.");
        });

        ["ftSearch", "ftFeeder", "ftFilter"].forEach((id) => el(id).addEventListener("input", renderList));
        rebuildMarkersAndFilters();
    };
})();

window.initFieldTagging(map, "fieldPanel");
