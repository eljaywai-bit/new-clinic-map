// OpenStreetMap(Leaflet) 어댑터. 키가 필요 없고, 카카오맵을 못 불러올 때 대체용으로 씁니다.
window.MapProviders = window.MapProviders || {};
window.MapProviders.leaflet = function createLeafletMap(el, opts) {
  const map = L.map(el, { zoomControl: false }).setView([opts.center.lat, opts.center.lng], 14);
  L.control.zoom({ position: "topright" }).addTo(map);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const oldLayer = L.layerGroup().addTo(map);
  const newLayer = L.layerGroup().addTo(map);
  const circle = L.circle([opts.center.lat, opts.center.lng], {
    radius: 3000, color: "#1d2430", weight: 1, opacity: 0.35, fillOpacity: 0.03, dashArray: "4 4", interactive: false,
  }).addTo(map);
  const me = L.marker([0, 0], {
    icon: L.divIcon({ className: "", html: '<div class="me-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
    interactive: false, keyboard: false,
  });
  const styleNew = (c) => ({ radius: 9, color: "#fff", weight: 2, fillColor: c, fillOpacity: 1 });
  const styleNormal = (c) => ({ radius: 6, color: "#fff", weight: 1.5, fillColor: c, fillOpacity: 1 });
  const styleOld = (c) => ({ radius: 6.5, color: "#fff", weight: 1, opacity: 0.6, fillColor: c, fillOpacity: 0.45 });
  let markers = new Map();

  return Promise.resolve({
    name: "leaflet",
    // padBottom: 아래쪽이 목록에 가려진 높이(px) → 보이는 부분의 가운데를 돌려줌
    getCenter(padBottom = 0) {
      const s = map.getSize();
      const c = map.containerPointToLatLng([s.x / 2, Math.max(0, s.y - padBottom) / 2]);
      return { lat: c.lat, lng: c.lng };
    },
    setRadius(center, radius) { circle.setLatLng([center.lat, center.lng]).setRadius(radius); },
    fitRadius(center, radius, padBottom = 0) {
      circle.setLatLng([center.lat, center.lng]).setRadius(radius); // 원을 먼저 옮겨야 새 위치로 맞춰짐
      map.fitBounds(circle.getBounds(), { paddingTopLeft: [10, 10], paddingBottomRight: [10, 10 + padBottom] });
    },
    setMe(pos) { me.setLatLng([pos.lat, pos.lng]).addTo(map); },
    setMarkers(items, onClick) {
      oldLayer.clearLayers(); newLayer.clearLayers(); markers = new Map();
      for (const it of items) {
        let m;
        if (it.count > 1) { // 같은 건물 여러 곳: 점 + 개수
          const mk = it.mk || (it.isNew ? "new" : "old");
          const size = mk === "new" ? 18 : mk === "old" ? 13 : 12;
          m = L.marker([it.y, it.x], {
            icon: L.divIcon({
              className: "",
              html: `<div class="kgrp"><div class="kdot ${mk}" style="--c:${it.color}"></div><span class="kcnt">${it.count}</span></div>`,
              iconSize: [size, size], iconAnchor: [size / 2, size / 2],
            }),
            zIndexOffset: 500,
          });
        } else {
          m = L.circleMarker([it.y, it.x], it.mk === "normal" ? styleNormal(it.color) : it.isNew ? styleNew(it.color) : styleOld(it.color));
        }
        m.bindPopup(() => opts.popupContent(it, m._focusId), { maxWidth: 280, autoPanPaddingTopLeft: [10, 70] })
          .on("click", () => { m._focusId = null; onClick(it.id); });
        (it.isNew ? newLayer : oldLayer).addLayer(m);
        for (const x of it.members || [it]) markers.set(x.id, m);
      }
    },
    focus(id) {
      const m = markers.get(id);
      if (!m) return;
      map.setView(m.getLatLng(), Math.max(map.getZoom(), 16));
      m._focusId = id;
      m.closePopup(); m.openPopup();
      m._focusId = null;
    },
  });
};
