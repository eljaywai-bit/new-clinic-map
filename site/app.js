(() => {
  "use strict";

  const DEFAULT_CENTER = { lat: 37.5663, lng: 126.9779, label: "서울시청" };
  const NEW_MONTHS = 3;   // 이 기간 이내 = 신규 (진하게)
  const SHOW_MONTHS = 12; // 신규 개원 탭: 이 기간이 지나면 표시 안 함
  const TILE_DEG = 0.05;  // 전체 병의원 타일 크기 (collector/build-tiles.mjs 와 같아야 함)
  const MAX_MARKERS = 600; // 전체 탭: 지도에 그리는 최대 마커 수 (가까운 순)
  const LIST_PAGE = 100;   // 목록 한 번에 보여줄 개수

  const $ = (id) => document.getElementById(id);
  const radiusSel = $("radius");
  // 탭별 반경 선택지와 기본값 (첫 번째가 아니라 default 가 기본)
  const RADII = {
    new: { list: [1000, 3000, 5000, 10000], def: 1000 },
    all: { list: [500, 1000, 5000, 10000], def: 500 },
  };
  const radiusPick = { new: RADII.new.def, all: RADII.all.def }; // 탭별로 마지막 선택 기억
  const fmtR = (r) => (r < 1000 ? `${r}m` : `${r / 1000}km`);
  function fillRadius(m) {
    radiusSel.innerHTML = "";
    for (const r of RADII[m].list) radiusSel.append(new Option(fmtR(r), r, false, r === radiusPick[m]));
  }
  fillRadius("new");
  const sortSel = $("sort");
  const listEl = $("list");
  const summaryEl = $("summary");
  const noticeEl = $("notice");

  let mode = "new";        // "new" = 신규 개원, "all" = 전체 병의원
  let recent = [];         // 신규 개원 데이터
  let recentJson = null;
  let allMeta = null;      // 전체 데이터 준비 여부
  const tiles = new Map(); // 타일키 → 기관 목록 (불러온 것만)
  let center = null;       // 검색 기준점
  let myPos = null;        // 실제 내 위치(있을 때만)
  let activeId = null;
  let periodMonths = 12;   // 개원 기간 필터 (신규 탭)
  let listLimit = LIST_PAGE;
  let renderToken = 0;
  const { GROUPS, classify } = window.Classify;
  const GROUP_BY_ID = Object.fromEntries(GROUPS.map((g) => [g.id, g]));
  const groupOn = new Set(GROUPS.map((g) => g.id)); // 진료과 필터
  const isMobile = () => window.matchMedia("(max-width: 859px)").matches;

  // ---------- 사용 통계 (기능별 사용 횟수만 기록, 위치·개인정보는 보내지 않음) ----------
  function track(name, title) {
    try { window.goatcounter?.count?.({ path: `evt/${name}`, title: title || name, event: true }); } catch {}
  }

  // ---------- 날짜 ----------
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const monthsAgo = (m) => { const d = new Date(today); d.setMonth(d.getMonth() - m); return d; };
  const NEW_CUTOFF = monthsAgo(NEW_MONTHS);
  const SHOW_CUTOFF = monthsAgo(SHOW_MONTHS);
  const parseYmd = (n) => { const s = String(n || ""); return s.length === 8 ? new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) : null; };
  const fmtDate = (d) => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
  function ago(d) {
    const days = Math.round((today - d) / 86400000);
    if (days <= 0) return "오늘 개원";
    if (days < 31) return `${days}일 전 개원`;
    if (days < 366) return `${Math.floor(days / 30.44)}개월 전 개원`;
    return `${d.getFullYear()}년 개원`;
  }

  // 원본 기관 → 화면용 (날짜·진료과·색·마커 모양)
  function prepare(it) {
    const date = parseYmd(it.d);
    const { g, s } = classify(it.n, it.t);
    const isNew = !!date && date >= NEW_CUTOFF && date <= today;
    const recentOpen = !!date && date >= SHOW_CUTOFF;
    // 신규 탭: 3개월 이내 진하게 / 이후 연하게, 전체 탭: 3개월 이내 진하게 / 나머지 보통
    return { ...it, date, isNew, recentOpen, g, s, color: GROUP_BY_ID[g].color };
  }
  const markStyle = (it) => (it.isNew ? "new" : mode === "new" ? "old" : "normal");

  // ---------- 거리 ----------
  function distance(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`);

  // ---------- 지도 (config.js 의 mapProvider 로 선택) ----------
  const CFG = window.APP_CONFIG || {};
  let mapApi = null;
  const mapOpts = { center: DEFAULT_CENTER, kakaoJsKey: CFG.kakaoJsKey, naverClientId: CFG.naverClientId, popupContent: (it, focusId) => popupNode(it, focusId) };

  function withTimeout(p, ms) {
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("지도 로딩 시간 초과")), ms))]);
  }
  async function initMap() {
    const el = $("map");
    const want = CFG.mapProvider || "leaflet";
    if (want !== "leaflet" && window.MapProviders[want]) {
      try { return await withTimeout(window.MapProviders[want](el, mapOpts), 8000); }
      catch (e) {
        console.warn(`[지도] ${want} 실패, OpenStreetMap 으로 대체:`, e.message);
        el.innerHTML = "";
      }
    }
    return window.MapProviders.leaflet(el, mapOpts);
  }

  // ---------- 팝업 내용 (지도 회사와 무관) ----------
  function popupNode(it, focusId) {
    if (it.members) return groupPopupNode(it, focusId);
    const box = document.createElement("div");
    box.className = "pop";
    const t = document.createElement("div"); t.className = "t"; t.textContent = it.n;
    const s = document.createElement("div"); s.className = "s";
    const when = it.date ? ` · ${fmtDate(it.date)} 개원${it.recentOpen ? ` (${ago(it.date)})` : ""}` : "";
    s.textContent = `${it.s}${it.s === it.t ? "" : ` · ${it.t}`}${when}`;
    const a = document.createElement("div"); a.textContent = it.a;
    const links = document.createElement("div"); links.className = "links";
    if (it.p) {
      const tel = document.createElement("a"); tel.href = `tel:${it.p.replace(/[^0-9+]/g, "")}`; tel.textContent = `☎ ${it.p}`;
      tel.addEventListener("click", () => track("call", "전화 걸기"));
      links.append(tel);
    }
    const route = document.createElement("a");
    // 길찾기: 네이버 지도를 쓰면 네이버지도, 아니면 카카오맵으로 연결
    route.href = (mapApi?.name || CFG.mapProvider) === "naver"
      ? `https://map.naver.com/p/search/${encodeURIComponent(it.n)}`
      : `https://map.kakao.com/link/to/${encodeURIComponent(it.n)},${it.y},${it.x}`;
    route.target = "_blank"; route.rel = "noopener"; route.textContent = "길찾기";
    route.addEventListener("click", () => track("route", "길찾기"));
    links.append(route);
    box.append(t, s, a, links);
    return box;
  }

  // 같은 건물 여러 곳: 목록형 팝업 (이름을 누르면 아래 목록에서 해당 병의원 강조)
  function groupPopupNode(g, focusId) {
    const box = document.createElement("div");
    box.className = "pop group";
    const t = document.createElement("div"); t.className = "t";
    t.textContent = `이 건물 ${g.count}곳`;
    const a = document.createElement("div"); a.className = "s"; a.textContent = g.a.split(",")[0]; // 층 정보는 각 줄에
    const ul = document.createElement("ul"); ul.className = "pop-list";
    let focusEl = null;
    for (const it of g.members) {
      const li = document.createElement("li");
      if (it.mk === "old") li.classList.add("is-old");
      if (it.id === focusId) { li.classList.add("on"); focusEl = li; }
      const nm = document.createElement("button"); nm.type = "button"; nm.className = "pl-name";
      const dot = document.createElement("span"); dot.className = "dot"; dot.style.background = it.color;
      nm.append(dot, it.n);
      if (it.isNew) { const b = document.createElement("span"); b.className = "badge-new"; b.textContent = "NEW"; nm.append(b); }
      nm.addEventListener("click", () => {
        ul.querySelector(".on")?.classList.remove("on"); li.classList.add("on");
        highlight(it.id, true); track("group-item", "같은 건물 목록에서 선택");
      });
      const sub = document.createElement("div"); sub.className = "pl-sub";
      const when = it.date ? ` · ${ago(it.date)}` : "";
      const floor = (it.a.split(",").slice(1).join(",").match(/(지하\s*)?\d+(\s*[~,·-]\s*\d+)*\s*층/) || [""])[0].replace(/\s+/g, "");
      sub.append(`${it.s}${floor ? ` · ${floor}` : ""}${when}`);
      if (it.p) {
        const tel = document.createElement("a"); tel.href = `tel:${it.p.replace(/[^0-9+]/g, "")}`; tel.textContent = `☎ ${it.p}`;
        tel.addEventListener("click", () => track("call", "전화 걸기"));
        sub.append(" · ", tel);
      }
      li.append(nm, sub);
      ul.append(li);
    }
    const links = document.createElement("div"); links.className = "links";
    const route = document.createElement("a");
    route.href = (mapApi?.name || CFG.mapProvider) === "naver"
      ? `https://map.naver.com/p/search/${encodeURIComponent(g.a)}`
      : `https://map.kakao.com/link/to/${encodeURIComponent(g.a)},${g.y},${g.x}`;
    route.target = "_blank"; route.rel = "noopener"; route.textContent = "길찾기";
    route.addEventListener("click", () => track("route", "길찾기"));
    links.append(route);
    box.append(t, a, ul, links);
    if (focusEl) requestAnimationFrame(() => focusEl.scrollIntoView({ block: "nearest" }));
    return box;
  }

  // ---------- 전체 병의원: 타일 불러오기 ----------
  const tileKey = (lat, lng) => `${Math.floor(lat / TILE_DEG)}_${Math.floor(lng / TILE_DEG)}`;
  function tilesAround(c, radius) {
    const dLat = radius / 111320, dLng = radius / (111320 * Math.cos((c.lat * Math.PI) / 180));
    const keys = [];
    for (let a = Math.floor((c.lat - dLat) / TILE_DEG); a <= Math.floor((c.lat + dLat) / TILE_DEG); a++)
      for (let b = Math.floor((c.lng - dLng) / TILE_DEG); b <= Math.floor((c.lng + dLng) / TILE_DEG); b++) keys.push(`${a}_${b}`);
    return keys;
  }
  function loadTile(k) {
    if (tiles.has(k)) return tiles.get(k);
    const p = fetch(`data/all/${k}.json?v=${encodeURIComponent(allMeta?.updatedAt || "")}`)
      .then((r) => (r.ok ? r.json() : { rows: [] })) // 바다·산 등 병원 없는 칸은 파일이 없음
      .catch(() => ({ rows: [] }))
      .then(({ rows }) => {
        const list = rows.map(([n, t, a, p, d, y, x], i) => prepare({ id: `${k}:${i}`, n, t, a, p, d, y, x }));
        tiles.set(k, list);
        return list;
      });
    tiles.set(k, p);
    return p;
  }

  // ---------- 렌더 ----------
  async function render() {
    if (!center) return;
    const token = ++renderToken;
    const radius = Number(radiusSel.value);
    mapApi.setRadius(center, radius);

    let source;
    if (mode === "new") {
      const since = monthsAgo(periodMonths);
      source = recent.filter((it) => it.date >= since);
    } else {
      if (!allMeta?.available) return renderUnavailable();
      summaryEl.textContent = "주변 병의원을 불러오는 중…";
      const lists = await Promise.all(tilesAround(center, radius).map(loadTile));
      if (token !== renderToken) return; // 그사이 다른 검색이 시작됨
      source = lists.flat();
    }

    // 반경으로 거르고 → 진료과별 개수 집계 → 진료과 필터
    const counts = Object.fromEntries(GROUPS.map((g) => [g.id, 0]));
    const near = [];
    for (const it of source) {
      const dist = distance(center, { lat: it.y, lng: it.x });
      if (dist > radius) continue;
      counts[it.g]++;
      if (groupOn.has(it.g)) near.push({ ...it, dist, mk: markStyle(it) });
    }
    updateChips(counts);
    const byDist = (a, b) => a.dist - b.dist;
    const byDate = (a, b) => (b.date || 0) - (a.date || 0) || a.dist - b.dist;
    const sorter = sortSel.value === "date" ? byDate : byDist;

    // 지도 마커: 전체 탭은 가까운 곳부터 최대 MAX_MARKERS 개 (신규가 위에 그려지도록 순서 정렬)
    const forMap = mode === "all" ? [...near].sort(byDist).slice(0, MAX_MARKERS) : near;
    const order = { old: 0, normal: 1, new: 2 };
    // 같은 건물(좌표가 같은 곳)은 마커 하나로 묶고 개수를 표시
    const spots = new Map();
    for (const it of forMap) {
      const k = `${it.y.toFixed(5)},${it.x.toFixed(5)}`;
      if (!spots.has(k)) spots.set(k, []);
      spots.get(k).push(it);
    }
    const markersData = [...spots.values()].map((ms) => {
      if (ms.length === 1) return ms[0];
      ms.sort((a, b) => order[b.mk] - order[a.mk] || (b.date || 0) - (a.date || 0) || a.n.localeCompare(b.n, "ko"));
      return { ...ms[0], members: ms, count: ms.length };
    });
    markersData.sort((a, b) => order[a.mk] - order[b.mk]);
    mapApi.setMarkers(markersData, (id) => { highlight(id, true); track("marker-click", "지도 마커 클릭"); });

    // 요약
    summaryEl.innerHTML = "";
    const label = center === myPos ? "내 위치" : "선택한 지역";
    const freshCount = near.filter((i) => i.isNew).length;
    if (mode === "new") {
      summaryEl.append(`${label} ${fmtR(radius)} · ${periodMonths}개월 이내 `, strong(`${near.length}곳`),
        ` (신규 `, strong(`${freshCount}`, "n"), `)`);
    } else {
      summaryEl.append(`${label} ${fmtR(radius)} · 병의원 `, strong(`${near.length}곳`),
        ` (최근 3개월 개원 `, strong(`${freshCount}`, "n"), `)`);
      if (near.length > MAX_MARKERS) summaryEl.append(` · 지도에는 가까운 ${MAX_MARKERS}곳`);
    }

    // 목록
    listEl.innerHTML = "";
    if (!near.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = !groupOn.size ? "진료과를 하나 이상 선택해 주세요."
        : mode === "new" ? `최근 ${periodMonths}개월 안에 개원한 곳이 없어요. 반경이나 기간을 넓혀 보세요.`
        : "이 반경에는 병의원이 없어요. 반경을 넓혀 보세요.";
      listEl.append(li);
      return;
    }
    if (mode === "new") {
      const fresh = near.filter((i) => i.isNew).sort(sorter);
      const older = near.filter((i) => !i.isNew).sort(sorter);
      fresh.forEach((it) => listEl.append(itemNode(it)));
      if (older.length) {
        const d = document.createElement("li");
        d.className = "divider";
        d.textContent = `개원 3~${periodMonths}개월 (${older.length})`;
        listEl.append(d);
        older.forEach((it) => listEl.append(itemNode(it)));
      }
    } else {
      const sorted = near.sort(sorter);
      sorted.slice(0, listLimit).forEach((it) => listEl.append(itemNode(it)));
      if (sorted.length > listLimit) {
        const li = document.createElement("li");
        const more = document.createElement("button");
        more.type = "button"; more.className = "more";
        more.textContent = `더 보기 (${sorted.length - listLimit}곳 남음)`;
        more.onclick = () => { listLimit += LIST_PAGE; render(); };
        li.append(more);
        listEl.append(li);
      }
    }
  }

  function renderUnavailable() {
    mapApi.setMarkers([], () => {});
    updateChips(Object.fromEntries(GROUPS.map((g) => [g.id, 0])));
    summaryEl.textContent = "전체 병의원 데이터를 준비하고 있어요.";
    listEl.innerHTML = "";
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "전체 병의원 데이터는 다음 데이터 갱신 후 이용할 수 있어요. 신규 개원 탭은 지금 이용할 수 있습니다.";
    listEl.append(li);
  }

  function tag(text) { const t = document.createElement("span"); t.className = "tag"; t.textContent = text; return t; }
  function strong(text, cls) { const b = document.createElement("b"); if (cls) b.className = cls; b.textContent = text; return b; }

  function itemNode(it) {
    const li = document.createElement("li");
    li.className = `item ${it.mk === "new" ? "is-new" : it.mk === "old" ? "is-old" : ""}`;
    li.dataset.id = it.id;
    li.tabIndex = 0;

    const row1 = document.createElement("div"); row1.className = "row1";
    const gdot = document.createElement("span"); gdot.className = "gdot"; gdot.style.setProperty("--c", it.color);
    gdot.title = GROUP_BY_ID[it.g].label;
    row1.append(gdot);
    if (it.isNew) { const b = document.createElement("span"); b.className = "badge"; b.textContent = "NEW"; row1.append(b); }
    const name = document.createElement("span"); name.className = "name"; name.textContent = it.n;
    row1.append(name, tag(it.s));
    if (it.t !== it.s && it.t !== "의원" && it.t !== "치과의원") row1.append(tag(it.t));

    const meta = document.createElement("div"); meta.className = "meta";
    const dist = document.createElement("span"); dist.textContent = fmtDist(it.dist);
    if (it.date) {
      const when = document.createElement("span"); when.className = "when"; when.textContent = ago(it.date);
      meta.append(when);
      if (it.recentOpen) { const date = document.createElement("span"); date.textContent = fmtDate(it.date); meta.append(date); }
    }
    meta.append(dist);

    const addr = document.createElement("div"); addr.className = "addr"; addr.textContent = it.a;
    li.append(row1, meta, addr);

    const open = () => {
      track("list-click", "목록에서 병원 선택");
      if (isMobile()) setSheet("peek"); // 목록을 내려서 지도가 보이게
      mapApi.focus(it.id);
      highlight(it.id, false);
    };
    li.addEventListener("click", open);
    li.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    return li;
  }

  function highlight(id, scroll) {
    if (activeId) listEl.querySelector(`[data-id="${CSS.escape(activeId)}"]`)?.classList.remove("active");
    activeId = id;
    const el = listEl.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (el) { el.classList.add("active"); if (scroll) el.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
  }

  async function searchAt(pos, fit = true) {
    center = pos;
    listLimit = LIST_PAGE;
    // 모바일은 아래쪽을 목록이 가리므로 그만큼 여백을 두고 맞춤
    if (fit) mapApi.fitRadius(center, Number(radiusSel.value), isMobile() ? snapHeights()[sheetState] : 0);
    await render();
  }

  // ---------- 탭 (신규 개원 / 전체 병의원) ----------
  function setMode(m, { silent = false } = {}) {
    if (mode === m) return;
    mode = m;
    const prevR = Number(radiusSel.value);
    fillRadius(m); // 탭마다 반경 선택지·기본값이 다름
    document.body.dataset.mode = m;
    for (const b of $("mode").children) b.classList.toggle("on", b.dataset.mode === m);
    sortSel.querySelector('option[value="date"]').textContent = m === "new" ? "최근 개원 순" : "개원일 최신 순";
    updateFoot();
    if (!silent) { track(`mode-${m}`, m === "new" ? "신규 개원 탭" : "전체 병의원 탭"); searchAt(center, Number(radiusSel.value) !== prevR); }
  }
  $("mode").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-mode]");
    if (b) setMode(b.dataset.mode);
  });

  // ---------- 필터 ----------
  const chipEls = {};
  for (const g of GROUPS) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "chip"; b.style.setProperty("--c", g.color);
    b.setAttribute("aria-pressed", "true");
    b.title = g.desc;
    const dot = document.createElement("i");
    const lbl = document.createElement("span"); lbl.textContent = g.label;
    const cnt = document.createElement("span"); cnt.className = "cnt";
    b.append(dot, lbl, cnt);
    b.addEventListener("click", () => {
      if (groupOn.has(g.id)) groupOn.delete(g.id); else groupOn.add(g.id);
      b.classList.toggle("off", !groupOn.has(g.id));
      b.setAttribute("aria-pressed", String(groupOn.has(g.id)));
      track("filter-group", "진료과 필터");
      render();
    });
    $("groups").append(b);
    chipEls[g.id] = cnt;
  }
  function updateChips(counts) { for (const g of GROUPS) chipEls[g.id].textContent = counts[g.id]; }

  $("period").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-m]");
    if (!b) return;
    periodMonths = Number(b.dataset.m);
    for (const x of $("period").children) x.classList.toggle("on", x === b);
    track(`period-${periodMonths}`, `기간 필터 ${periodMonths}개월`);
    render();
  });

  // ---------- 전국 이름 검색 ----------
  const qEl = $("q");
  const resEl = $("search-results");
  let nameIndex = null; // { regions, types, items:[[이름, 지역, 종별, 타일, 순번]] }
  let nameIndexP = null;
  const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "");
  function loadNames() {
    if (!nameIndexP) {
      nameIndexP = fetch(`data/names.json?v=${encodeURIComponent(allMeta?.updatedAt || "")}`)
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then((j) => { j.items.forEach((row) => row.push(norm(row[0]))); nameIndex = j; return j; })
        .catch((e) => { nameIndexP = null; throw e; });
    }
    return nameIndexP;
  }
  function tileCenter(k) {
    const [a, b] = k.split("_").map(Number);
    return { lat: (a + 0.5) * TILE_DEG, lng: (b + 0.5) * TILE_DEG };
  }
  function showResults(nodes) { resEl.innerHTML = ""; resEl.append(...nodes); resEl.hidden = !nodes.length; }
  function msg(text) { const li = document.createElement("li"); li.className = "sr-msg"; li.textContent = text; return li; }

  let qTimer = 0;
  async function doSearch() {
    const q = norm(qEl.value);
    if (q.length < 1) return showResults([]);
    if (!allMeta?.available) return showResults([msg("전체 병의원 데이터를 준비하고 있어요. 다음 갱신 후 이용할 수 있어요.")]);
    if (!nameIndex) {
      showResults([msg("전국 병의원 목록을 불러오는 중…")]);
      try { await loadNames(); } catch { return showResults([msg("목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.")]); }
      if (norm(qEl.value) !== q) return;
    }
    const base = center || DEFAULT_CENTER;
    const hits = [];
    for (const row of nameIndex.items) {
      const pos = row[5].indexOf(q);
      if (pos < 0) continue;
      hits.push({ row, starts: pos === 0 ? 0 : 1, dist: distance(base, tileCenter(row[3])) });
    }
    hits.sort((a, b) => a.starts - b.starts || a.dist - b.dist || a.row[0].length - b.row[0].length);
    const nodes = hits.slice(0, 30).map(({ row }) => {
      const [n, ri, ti, k, i] = row;
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "sr-item";
      const nm = document.createElement("span"); nm.className = "sr-name"; nm.textContent = n;
      const sub = document.createElement("span"); sub.className = "sr-sub";
      sub.textContent = `${nameIndex.types[ti]} · ${nameIndex.regions[ri]}`;
      btn.append(nm, sub);
      btn.onclick = () => pickResult(k, i);
      li.append(btn);
      return li;
    });
    if (!nodes.length) nodes.push(msg("검색 결과가 없어요."));
    else if (hits.length > 30) nodes.push(msg(`외 ${hits.length - 30}곳 · 더 자세히 입력해 보세요`));
    showResults(nodes);
  }
  async function pickResult(k, i) {
    track("search-select", "이름 검색 결과 선택");
    showResults([]);
    qEl.blur();
    const list = await loadTile(k);
    const it = list[i];
    if (!it) return;
    setMode("all", { silent: true });
    if (isMobile()) setSheet("peek");
    await searchAt({ lat: it.y, lng: it.x });
    mapApi.focus(it.id);
    highlight(it.id, true);
  }
  qEl.addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(doSearch, 150); });
  qEl.addEventListener("focus", () => { if (allMeta?.available) loadNames().catch(() => {}); if (qEl.value) doSearch(); });
  qEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") resEl.querySelector(".sr-item")?.click();
    if (e.key === "Escape") { showResults([]); qEl.blur(); }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".search")) showResults([]); });

  // ---------- 모바일 목록 시트 (끌어서 올리고 내리기) ----------
  const sheet = $("sheet");
  const head = $("sheet-head");
  let sheetState = "half";
  function snapHeights() {
    const H = $("layout").clientHeight;
    return { peek: head.offsetHeight, half: Math.round(H * 0.45), full: Math.round(H * 0.92) };
  }
  function setSheet(state) {
    sheetState = state;
    sheet.style.setProperty("--sheet-h", `${snapHeights()[state]}px`);
  }
  let drag = null;
  head.addEventListener("pointerdown", (e) => {
    if (!isMobile()) return;
    drag = { y: e.clientY, h: sheet.offsetHeight, moved: false };
    head.setPointerCapture(e.pointerId);
    sheet.classList.add("dragging");
  });
  head.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 4) drag.moved = true;
    const { peek, full } = snapHeights();
    sheet.style.setProperty("--sheet-h", `${Math.max(peek, Math.min(full, drag.h + dy))}px`);
  });
  const endDrag = () => {
    if (!drag) return;
    sheet.classList.remove("dragging");
    if (!drag.moved) {
      setSheet(sheetState === "peek" ? "half" : sheetState === "half" ? "full" : "peek"); // 탭하면 단계 전환
    } else {
      const h = sheet.offsetHeight, snaps = snapHeights();
      const best = Object.entries(snaps).sort((a, b) => Math.abs(a[1] - h) - Math.abs(b[1] - h))[0][0];
      setSheet(best);
    }
    drag = null;
  };
  head.addEventListener("pointerup", endDrag);
  head.addEventListener("pointercancel", endDrag);
  window.addEventListener("resize", () => { if (isMobile()) setSheet(sheetState); });
  if (isMobile()) setSheet("half");

  // ---------- 위치 ----------
  function showNotice(msgText) { noticeEl.textContent = msgText; noticeEl.hidden = !msgText; }

  function locate() {
    if (!("geolocation" in navigator)) {
      showNotice(`이 브라우저는 위치 기능을 지원하지 않아 ${DEFAULT_CENTER.label} 기준으로 보여드려요. 지도를 옮긴 뒤 '이 지역에서 찾기'를 눌러보세요.`);
      return searchAt(DEFAULT_CENTER);
    }
    summaryEl.textContent = "위치를 확인하는 중…";
    navigator.geolocation.getCurrentPosition(
      (p) => {
        myPos = { lat: p.coords.latitude, lng: p.coords.longitude };
        track("locate-ok", "내 위치로 찾기 (위치 허용)");
        mapApi.setMe(myPos);
        showNotice("");
        searchAt(myPos);
      },
      () => {
        track("locate-denied", "위치 권한 거부/실패");
        showNotice(`위치 권한이 없어 ${DEFAULT_CENTER.label} 기준으로 보여드려요. 브라우저에서 위치 권한을 허용하거나, 지도를 옮긴 뒤 '이 지역에서 찾기'를 눌러보세요.`);
        if (!center) searchAt(DEFAULT_CENTER);
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
    );
  }

  $("btn-me").addEventListener("click", locate);
  $("btn-here").addEventListener("click", () => {
    track("search-here", "이 지역에서 찾기");
    // 휴대폰은 아래 목록이 지도를 덮으므로, 보이는 지도 부분의 가운데를 기준으로
    searchAt(mapApi.getCenter(isMobile() ? snapHeights()[sheetState] : 0));
  });
  radiusSel.addEventListener("change", () => {
    radiusPick[mode] = Number(radiusSel.value);
    track(`radius-${fmtR(radiusPick[mode])}`, `반경 ${fmtR(radiusPick[mode])}`);
    searchAt(center);
  });
  sortSel.addEventListener("change", () => { listLimit = LIST_PAGE; render(); });

  function updateFoot() {
    if (!recentJson) return;
    const upd = new Date(recentJson.updatedAt);
    $("foot").textContent =
      `${recentJson.sample ? "※ 화면 확인용 샘플 데이터입니다. " : ""}` +
      `출처: 건강보험심사평가원 병원정보서비스 · 데이터 갱신 ${fmtDate(upd)} · ` +
      (mode === "new" ? "개설일자 기준이며 실제 개원일·이전 개원 여부와 다를 수 있습니다. " : "진료과는 기관 이름 기준으로 분류되어 실제와 다를 수 있습니다. ") +
      "한방병원·한의원·약국은 제외됩니다.";
  }

  // ---------- 데이터 + 지도 로딩 ----------
  const getJson = (u) => fetch(u, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const metaP = getJson("data/all-meta.json").catch(() => ({ available: false }));
  document.body.dataset.mode = mode;

  Promise.all([getJson("data/clinics.json"), metaP, initMap()])
    .then(([json, meta, api]) => {
      mapApi = api;
      allMeta = meta;
      recentJson = json;
      document.body.dataset.map = api.name;
      recent = json.items.map(prepare).filter((it) => it.date && it.date >= SHOW_CUTOFF && it.date <= today);
      updateFoot();
      locate();
    })
    .catch((e) => { console.error(e); summaryEl.textContent = "데이터를 불러오지 못했어요. 잠시 후 다시 시도해 주세요."; });
})();
