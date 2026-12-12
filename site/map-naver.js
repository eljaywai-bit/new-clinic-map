// 네이버지도 어댑터. map-kakao.js / map-leaflet.js 와 같은 모양의 객체를 돌려줍니다.
window.MapProviders = window.MapProviders || {};
window.MapProviders.naver = function createNaverMap(el, opts) {
  return new Promise((resolve, reject) => {
    // 인증 실패(키 오류·도메인 미등록) 시 네이버가 이 함수를 호출함
    window.navermap_authFailure = () => {
      console.error("[지도] 네이버지도 인증 실패: 네이버클라우드 Maps 의 Client ID·Web 서비스 URL·Dynamic Map 선택을 확인하세요.");
      reject(new Error("네이버지도 인증 실패"));
    };
    const s = document.createElement("script");
    s.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(opts.naverClientId)}`;
    s.onerror = () => reject(new Error("네이버지도 스크립트를 불러오지 못했습니다."));
    s.onload = () => {
      if (!window.naver || !naver.maps) return reject(new Error("네이버지도 초기화 실패"));
      // 인증 실패는 지도 생성 "이후"에 비동기로 알려오므로, 지도 타일이 실제로 뜬 뒤에 완료 처리
      try {
        const api = build();
        naver.maps.Event.once(api._map, "tilesloaded", () => resolve(api));
      } catch (e) { reject(e); }
    };
    document.head.append(s);
  });

  function build() {
    const N = naver.maps;
    const LL = (p) => new N.LatLng(p.lat, p.lng);
    // 네이버지도는 지도 상자에 position:relative 를 강제로 넣어서, 화면 꽉 채우기(absolute) 설정이
    // 풀리고 높이가 0이 되어 지도가 안 보임 → 안쪽에 100% 크기 상자를 따로 만들어 넘김
    const box = document.createElement("div");
    box.style.cssText = "width:100%;height:100%;";
    el.append(box);
    const map = new N.Map(box, {
      center: LL(opts.center), zoom: 14,
      zoomControl: true,
      zoomControlOptions: { position: N.Position.RIGHT_CENTER, style: N.ZoomControlStyle.SMALL },
      scaleControl: false, mapDataControl: false, logoControlOptions: { position: N.Position.BOTTOM_LEFT },
    });

    const circle = new N.Circle({
      map, center: LL(opts.center), radius: 3000,
      strokeColor: "#1d2430", strokeOpacity: 0.4, strokeWeight: 1, strokeStyle: "dash",
      fillColor: "#1d2430", fillOpacity: 0.03, clickable: false,
    });

    const meEl = document.createElement("div");
    meEl.className = "me-dot";
    const me = new N.Marker({ position: LL(opts.center), icon: { content: meEl, anchor: new N.Point(8, 8) }, zIndex: 300, clickable: false });

    let markers = new Map(); // id -> { marker, item }
    const info = new N.InfoWindow({
      content: "", borderWidth: 0, backgroundColor: "transparent", disableAnchor: true,
      pixelOffset: new N.Point(0, -6),
    });
    N.Event.addListener(map, "click", () => info.close());

    function openPopup(o, focusId) {
      const wrap = document.createElement("div");
      wrap.className = "kpop";
      const close = document.createElement("button");
      close.type = "button"; close.className = "kpop-close"; close.textContent = "×";
      close.setAttribute("aria-label", "닫기");
      close.onclick = () => info.close();
      wrap.append(close, opts.popupContent(o.item, focusId));
      info.setContent(wrap);
      info.open(map, o.marker);
    }

    return {
      _map: map,
      name: "naver",
      // padBottom: 아래쪽이 목록에 가려진 높이(px) → 보이는 부분의 가운데를 돌려줌
      getCenter(padBottom = 0) {
        const c = map.getCenter();
        const h = box.clientHeight;
        if (!padBottom || !h || !map.getBounds) return { lat: c.lat(), lng: c.lng() };
        const b = map.getBounds(); // 화면 위끝~아래끝 위도를 비율로 나눠 계산
        const n = b.getMax().lat(), s = b.getMin().lat();
        const y = Math.max(0, h - padBottom) / 2;
        return { lat: n - ((n - s) * y) / h, lng: c.lng() };
      },
      setRadius(center, radius) { circle.setCenter(LL(center)); circle.setRadius(radius); },
      fitRadius(center, radius, padBottom = 0) {
        circle.setCenter(LL(center)); circle.setRadius(radius); // 원을 먼저 옮겨야 새 위치로 맞춰짐
        map.fitBounds(circle.getBounds(), { top: 10, right: 10, bottom: 10 + padBottom, left: 10 });
      },
      setMe(pos) { me.setPosition(LL(pos)); me.setMap(map); },
      setMarkers(items, onClick) {
        info.close();
        markers.forEach(({ marker }) => marker.setMap(null));
        markers = new Map();
        for (const it of items) {
          const mk = it.mk || (it.isNew ? "new" : "old");
          const size = mk === "new" ? 18 : mk === "old" ? 13 : 12;
          const dot = document.createElement("div");
          dot.className = `kdot ${mk}`;
          dot.style.setProperty("--c", it.color);
          let content = dot;
          if (it.count > 1) { // 같은 건물 여러 곳: 점 + 개수
            content = document.createElement("div");
            content.className = "kgrp";
            const cnt = document.createElement("span"); cnt.className = "kcnt"; cnt.textContent = it.count;
            content.append(dot, cnt);
          }
          const marker = new N.Marker({
            map, position: LL({ lat: it.y, lng: it.x }), title: it.count > 1 ? `${it.n} 외 ${it.count - 1}곳` : it.n,
            icon: { content, anchor: new N.Point(size / 2, size / 2) },
            zIndex: (it.isNew ? 200 : 100) + (it.count > 1 ? 50 : 0),
          });
          const o = { marker, item: it };
          N.Event.addListener(marker, "click", () => { openPopup(o); onClick(it.id); });
          for (const m of it.members || [it]) markers.set(m.id, o); // 묶인 병의원 모두 이 마커로 찾아감
        }
      },
      focus(id) {
        const o = markers.get(id);
        if (!o) return;
        if (map.getZoom() < 16) map.setZoom(16, false);
        map.panTo(LL({ lat: o.item.y, lng: o.item.x }));
        openPopup(o, id);
      },
    };
  }
};
