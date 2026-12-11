// cache/all.json(전국 전체)을 화면에서 쓰기 좋은 형태로 나눕니다.
//  - site/data/all/{타일}.json : 0.05도(약 5km) 격자별 병의원 목록 → 주변 반경 검색용
//  - site/data/names.json      : 전국 이름 검색용 목록 (처음 검색할 때만 내려받음)
//  - site/data/all-meta.json   : 생성 시각·개수 (전체 데이터 준비 여부 확인용)
// cache/all.json 이 없으면(첫 실행 전) available:false 만 기록하고 정상 종료합니다.

import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = resolve(ROOT, "cache/all.json");
const DATA = resolve(ROOT, "site/data");
const TILE_DIR = resolve(DATA, "all");
const TILE = 0.05; // 격자 크기(도). site/app.js 의 TILE_DEG 와 같아야 함

const tileKey = (lat, lng) => `${Math.floor(lat / TILE)}_${Math.floor(lng / TILE)}`;

// "경기도 수원시 장안구 ..." → "경기도 수원시 장안구", "서울특별시 강남구 ..." → "서울특별시 강남구"
function region(addr) {
  const t = String(addr || "").split(/\s+/);
  if (t.length < 2) return t[0] || "";
  if (/시$/.test(t[1]) && t[2] && /구$/.test(t[2])) return `${t[0]} ${t[1]} ${t[2]}`;
  return `${t[0]} ${t[1]}`;
}

async function main() {
  await mkdir(DATA, { recursive: true });
  let src;
  try {
    src = JSON.parse(await readFile(SRC, "utf8"));
  } catch {
    await writeFile(resolve(DATA, "all-meta.json"), JSON.stringify({ available: false }));
    console.log("cache/all.json 없음 → 전체 데이터 미생성 (다음 수집 후 생성됩니다)");
    return;
  }

  // 1) 타일별로 묶기
  const tiles = new Map();
  for (const it of src.items) {
    if (!it.y || !it.x) continue;
    const k = tileKey(it.y, it.x);
    if (!tiles.has(k)) tiles.set(k, []);
    tiles.get(k).push(it);
  }

  await rm(TILE_DIR, { recursive: true, force: true });
  await mkdir(TILE_DIR, { recursive: true });

  // 2) 타일 파일 + 이름 검색 목록
  const regions = [], regionIdx = new Map();
  const types = [], typeIdx = new Map();
  const idxOf = (arr, map, v) => { if (!map.has(v)) { map.set(v, arr.length); arr.push(v); } return map.get(v); };
  const names = [];
  let bytes = 0;

  for (const [k, list] of tiles) {
    list.sort((a, b) => a.n.localeCompare(b.n, "ko"));
    // 배열로 압축: [이름, 종별, 주소, 전화, 개설일, 위도, 경도]
    const rows = list.map((it) => [it.n, it.t, it.a, it.p || "", it.d || 0, it.y, it.x]);
    const body = JSON.stringify({ k, rows });
    bytes += Buffer.byteLength(body);
    await writeFile(resolve(TILE_DIR, `${k}.json`), body);
    list.forEach((it, i) => {
      // [이름, 지역번호, 종별번호, 타일, 타일 안 순번]
      names.push([it.n, idxOf(regions, regionIdx, region(it.a)), idxOf(types, typeIdx, it.t), k, i]);
    });
  }

  const namesBody = JSON.stringify({ regions, types, items: names });
  await writeFile(resolve(DATA, "names.json"), namesBody);
  await writeFile(resolve(DATA, "all-meta.json"), JSON.stringify({
    available: true, updatedAt: src.updatedAt, count: src.items.length, tileDeg: TILE, tiles: tiles.size,
  }));
  console.log(
    `전국 ${src.items.length}곳 → 타일 ${tiles.size}개 (${(bytes / 1e6).toFixed(1)}MB), ` +
    `이름 검색 ${(Buffer.byteLength(namesBody) / 1e6).toFixed(1)}MB`
  );
}

main().catch((err) => {
  console.error("타일 생성 실패:", err.message);
  process.exit(1);
});
