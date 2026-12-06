/* 순찰차 배치 지도 — 1단계
 * 무료·API 키 없음·서버 없음. 배치 데이터는 링크의 # 뒤에만 담긴다.
 */
'use strict';
(() => {
  // ───────── 설정값 ─────────
  const MISSIONS = [
    { name: '거점근무', color: '#1d4ed8' },
    { name: '교통관리', color: '#d97706' },
    { name: '순찰', color: '#059669' },
    { name: '대기', color: '#6b7280' },
    { name: '기타', color: '#7c3aed' },
  ];
  const SELECTED_COLOR = '#dc2626';
  const MIN_PLACE_ZOOM = 16;      // 이보다 넓게 보면 배치 불가 (오지정 방지)
  const GPS_WARN_M = 30;          // GPS 오차 경고 기준
  const DEFAULT_CARS = ['순찰21', '순찰22', '순찰23', '순찰24', '순찰25'];
  const DEFAULT_VIEW = { lat: 37.5665, lng: 126.9780, z: 15 };
  const LS = {
    cars: 'pcm.cars', nav: 'pcm.nav', myCar: 'pcm.myCar',
    draft: 'pcm.draft', draftPrev: 'pcm.draftPrev', view: 'pcm.view',
    templates: 'pcm.templates', theme: 'pcm.theme', home: 'pcm.home',
    arrive: 'pcm.arrive', seen: 'pcm.seen',
  };
  const NEAR_M = 200;              // 이 거리 안이면 정밀 안내 권장
  const DEFAULT_ARRIVE_M = 30;     // 기본 도착 판정 반경
  const DEFAULT_VALID_H = 12;     // 기본 유효시간 (교대 근무 기준)
  const MAX_TEMPLATES = 30;

  // ───────── 유틸 ─────────
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } };
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const uid = () => Math.random().toString(36).slice(2, 9);
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)}km`);
  const mission = (i) => MISSIONS[i] || MISSIONS[0];

  // a → b 방위각 (북=0°, 시계방향)
  function bearing(a, b) {
    const rad = Math.PI / 180;
    const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
    const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }
  const DIRS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
  const dirName = (deg) => DIRS[Math.round(deg / 45) % 8];

  function haversine(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  let toastTimer = null;
  function toast(msg, ms = 2800) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }

  const openModal = (id) => { $(id).hidden = false; };
  const closeModal = (id) => { $(id).hidden = true; };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    ['#assignModal', '#shareModal', '#settingsModal', '#qrModal', '#tplModal'].forEach(closeModal);
    if (guideOpen) closeGuide();
  });

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* 대체 방식 */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove(); return ok;
  }

  // ───────── 링크 인코딩 (형식 버전 1) ─────────
  // #1p<base64url(JSON)>  : 일반
  // #1e<base64url(salt16|iv12|AES-GCM 암호문)> : 비밀번호 잠금
  const b64u = {
    enc(bytes) {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    dec(str) {
      let s = str.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const bin = atob(s); const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    },
  };

  function compact(p) {
    return {
      t: p.title || '', n: p.no || 1, a: Math.round((p.at || Date.now()) / 60000),
      ...(p.valid > 0 ? { v: p.valid } : {}),
      c: p.items.map((i) => {
        const r = [i.car, Math.round(i.lat * 1e5), Math.round(i.lng * 1e5), i.m || 0, i.time || '', i.desc || '', i.memo || ''];
        while (r.length > 4 && r[r.length - 1] === '') r.pop();
        return r;
      }),
    };
  }

  // 링크는 외부에서 온 데이터이므로 형식을 엄격히 검사한다.
  function expand(o) {
    if (!o || typeof o !== 'object' || !Array.isArray(o.c)) throw new Error('형식 오류');
    const str = (v, n) => String(v ?? '').slice(0, n);
    const items = o.c.slice(0, 200).map((r) => {
      if (!Array.isArray(r)) throw new Error('형식 오류');
      const lat = Number(r[1]) / 1e5, lng = Number(r[2]) / 1e5;
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error('좌표 오류');
      const m = Number(r[3]);
      return {
        id: uid(), car: str(r[0], 20), lat, lng,
        m: Number.isInteger(m) && m >= 0 && m < MISSIONS.length ? m : 0,
        time: str(r[4], 30), desc: str(r[5], 80), memo: str(r[6], 200),
      };
    });
    const no = Number(o.n), v = Number(o.v);
    return {
      title: str(o.t, 40), no: Number.isInteger(no) && no > 0 ? no : 1,
      valid: Number.isInteger(v) && v > 0 && v <= 168 ? v : 0,
      at: Number.isFinite(Number(o.a)) ? Number(o.a) * 60000 : 0, items,
    };
  }

  async function deriveKey(pw, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encodePlan(p, pw) {
    const bytes = new TextEncoder().encode(JSON.stringify(compact(p)));
    if (!pw) return '1p' + b64u.enc(bytes);
    if (!window.crypto || !crypto.subtle) throw new Error('이 브라우저(또는 https가 아닌 주소)에서는 비밀번호 잠금을 사용할 수 없습니다.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(pw, salt);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    const all = new Uint8Array(28 + ct.length);
    all.set(salt, 0); all.set(iv, 16); all.set(ct, 28);
    return '1e' + b64u.enc(all);
  }

  async function decodePlan(h, pw) {
    const kind = h.slice(0, 2), body = h.slice(2);
    let bytes = b64u.dec(body);
    if (kind === '1e') {
      if (!window.crypto || !crypto.subtle) throw new Error('이 브라우저에서는 잠긴 지시를 열 수 없습니다.');
      const key = await deriveKey(pw, bytes.subarray(0, 16));
      bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(16, 28) }, key, bytes.subarray(28)));
    } else if (kind !== '1p') {
      throw new Error('지원하지 않는 링크 형식');
    }
    return expand(JSON.parse(new TextDecoder().decode(bytes)));
  }

  const baseUrl = () => location.href.split('#')[0];

  // ───────── 길안내 (앱 링크, API 키 불필요) ─────────
  const NAV = {
    kakao: { label: '카카오맵', cls: 'kakao',
      url: (i) => `https://map.kakao.com/link/to/${encodeURIComponent(navName(i))},${i.lat},${i.lng}` },
    naver: { label: '네이버지도', cls: '',
      url: (i) => `nmap://route/car?dlat=${i.lat}&dlng=${i.lng}&dname=${encodeURIComponent(navName(i))}&appname=${encodeURIComponent(location.hostname || 'patrol.map')}` },
    tmap: { label: '티맵', cls: '',
      // 티맵은 공식 문서가 없어 두 가지 매개변수 형식을 함께 넘긴다.
      url: (i) => {
        const n = encodeURIComponent(navName(i));
        return `tmap://route?rGoName=${n}&rGoX=${i.lng}&rGoY=${i.lat}&goalname=${n}&goalx=${i.lng}&goaly=${i.lat}`;
      } },
  };
  const navName = (i) => `${i.car} 배치지점`.replace(/[,/]/g, ' ');

  function startNav(app, item) {
    const url = NAV[app].url(item);
    if (url.startsWith('https:')) {
      const w = window.open(url, '_blank', 'noopener');
      if (!w) location.href = url;
      return;
    }
    location.href = url;
    setTimeout(() => {
      if (document.visibilityState === 'visible') toast(`${NAV[app].label} 앱이 열리지 않으면 설치 여부를 확인하세요.`, 4000);
    }, 1800);
  }

  // ───────── 지도 ─────────
  // 시작 위치: 지정한 시작 위치 > 마지막으로 본 위치 > 기본값(서울시청)
  const validView = (v) => v && Number.isFinite(v.lat) && Number.isFinite(v.lng) && Math.abs(v.lat) <= 90 && Math.abs(v.lng) <= 180;
  const homeView = () => { const h = load(LS.home, null); return validView(h) ? h : null; };
  const lastView = load(LS.view, null);
  const view = homeView() || (validView(lastView) ? lastView : DEFAULT_VIEW);
  const map = L.map('map', { zoomControl: false, tap: true }).setView([view.lat, view.lng], view.z);
  L.control.zoom({ position: 'topright', zoomInTitle: '확대', zoomOutTitle: '축소' }).addTo(map);
  L.control.scale({ position: 'bottomleft', imperial: false }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, crossOrigin: 'anonymous', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(map);
  const markerLayer = L.layerGroup().addTo(map);

  // 하단 패널 높이가 바뀌면 지도 크기 재계산
  if ('ResizeObserver' in window) new ResizeObserver(() => map.invalidateSize()).observe($('#map'));

  map.on('moveend', () => {
    const c = map.getCenter();
    store(LS.view, { lat: c.lat, lng: c.lng, z: map.getZoom() });
  });
  map.on('zoomend', updateZoomGuard);

  function pinIcon(item, state) {
    const color = state === 'selected' ? SELECTED_COLOR : mission(item.m).color;
    return L.divIcon({
      className: 'pin-wrap', iconSize: [0, 0], iconAnchor: [0, 0],
      html: `<div class="pin-dot"></div><div class="pin ${state}" style="--c:${color}">${esc(item.car)}</div>`,
    });
  }

  // ───────── 내 위치 (GPS) ─────────
  let me = null, meDot = null, meCircle = null, watchId = null;
  const geoErr = (e) => ({
    1: '위치 권한이 거부되었습니다. 브라우저 설정에서 위치 권한을 허용하세요. (카카오톡에서 열었다면 "다른 브라우저로 열기")',
    2: '현재 위치를 확인할 수 없습니다.',
    3: '위치 확인 시간이 초과되었습니다. 잠시 후 다시 시도하세요.',
  }[e && e.code] || '위치 확인에 실패했습니다.');

  function drawMe() {
    if (!me) return;
    const ll = [me.lat, me.lng];
    if (!meDot) {
      meCircle = L.circle(ll, { radius: me.acc, color: '#2563eb', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
      meDot = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false }).addTo(map);
    } else {
      meDot.setLatLng(ll); meCircle.setLatLng(ll); meCircle.setRadius(me.acc);
    }
  }

  function startWatch(onFix) {
    if (!('geolocation' in navigator)) { toast('이 브라우저는 위치 기능을 지원하지 않습니다.'); return; }
    if (me && onFix) onFix(me);
    if (watchId != null) return;
    let pending = me ? null : onFix;
    watchId = navigator.geolocation.watchPosition((p) => {
      me = {
        lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy,
        speed: p.coords.speed, heading: p.coords.heading, at: Date.now(),
      };
      drawMe();
      if (pending) { pending(me); pending = null; }
      if (mode === 'viewer') { renderCard(); renderGuide(); }
    }, (e) => {
      toast(geoErr(e), 5000);
      navigator.geolocation.clearWatch(watchId); watchId = null;
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }

  function getFix() {
    return new Promise((res, rej) => {
      if (!('geolocation' in navigator)) { rej(new Error('nogeo')); return; }
      navigator.geolocation.getCurrentPosition(
        (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
        rej, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }

  $('#btnLocate').addEventListener('click', () => {
    toast('내 위치 확인 중…', 1500);
    startWatch((m) => map.setView([m.lat, m.lng], Math.max(map.getZoom(), 17)));
  });

  // ───────── 공통 상태 ─────────
  let mode = 'editor';
  let cars = load(LS.cars, DEFAULT_CARS);
  let navApp = load(LS.nav, 'kakao');
  let arriveM = [10, 20, 30, 50].includes(load(LS.arrive, DEFAULT_ARRIVE_M)) ? load(LS.arrive, DEFAULT_ARRIVE_M) : DEFAULT_ARRIVE_M;
  if (!NAV[navApp]) navApp = 'kakao';

  // ═════════ 팀장: 배치 작성 ═════════
  const newPlan = (no = 1) => ({ title: '', no, at: 0, valid: DEFAULT_VALID_H, items: [], dirty: false, sharedNo: 0 });
  let plan = load(LS.draft, null);
  if (!plan || !Array.isArray(plan.items)) plan = newPlan();
  let undoStack = [];
  let tapMode = false;

  function commit(mutate) {
    undoStack.push(JSON.stringify(plan));
    if (undoStack.length > 50) undoStack.shift();
    mutate();
    plan.dirty = true;
    store(LS.draft, plan);
    renderEditor();
  }

  function updateZoomGuard() {
    if (mode !== 'editor') return;
    const low = map.getZoom() < MIN_PLACE_ZOOM;
    $('#zoomHint').hidden = !low;
    $('#btnPlaceCenter').textContent = low ? '🔍 확대하여 배치 준비' : '＋ 십자선 위치에 배치';
  }

  function renderEditor() {
    $('#hdrTitle').textContent = plan.title || '순찰차 배치 작성';
    $('#hdrSub').textContent = `${plan.no}차 지시 작성 중 · ${plan.items.length}대 배치`;
    $("#btnUndo").disabled = undoStack.length === 0;
    $('#btnShare').disabled = plan.items.length === 0;

    markerLayer.clearLayers();
    plan.items.forEach((it) => {
      const mk = L.marker([it.lat, it.lng], { icon: pinIcon(it, 'normal'), draggable: true, autoPan: true, keyboard: false });
      mk.on('click', () => openAssign({ item: it }));
      mk.on('dragend', () => {
        const ll = mk.getLatLng();
        commit(() => { const t = plan.items.find((x) => x.id === it.id); if (t) { t.lat = ll.lat; t.lng = ll.lng; } });
        toast(`${it.car} 위치를 옮겼습니다.`);
      });
      mk.addTo(markerLayer);
    });

    const ul = $('#assignList');
    if (!plan.items.length) {
      ul.innerHTML = '<li class="empty">지도를 움직여 십자선을 배치 지점에 맞춘 뒤 위 버튼을 누르세요.</li>';
      return;
    }
    const sorted = [...plan.items].sort((a, b) => a.car.localeCompare(b.car, 'ko', { numeric: true }));
    ul.innerHTML = sorted.map((it) => `
      <li data-id="${esc(it.id)}">
        <span class="sw" style="background:${mission(it.m).color}"></span>
        <div class="main">
          <div class="car">${esc(it.car)} <span class="opt">${esc(mission(it.m).name)}${it.time ? ' · ' + esc(it.time) : ''}</span></div>
          <div class="sub">${esc(it.desc || it.memo || `${it.lat.toFixed(5)}, ${it.lng.toFixed(5)}`)}</div>
        </div>
        <span class="edit">수정</span>
      </li>`).join('');
  }

  $('#assignList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const it = plan.items.find((x) => x.id === li.dataset.id);
    if (!it) return;
    map.setView([it.lat, it.lng], Math.max(map.getZoom(), 17));
    if (e.target.closest('.edit')) openAssign({ item: it });
  });

  $('#btnPlaceCenter').addEventListener('click', () => {
    if (map.getZoom() < MIN_PLACE_ZOOM) { map.setZoom(17); return; }
    const c = map.getCenter();
    openAssign({ lat: c.lat, lng: c.lng });
  });

  $('#btnPlaceGps').addEventListener('click', async () => {
    toast('현재 위치 확인 중… (정확도를 위해 실외에서 사용하세요)', 4000);
    try {
      const f = await getFix();
      me = f; drawMe();
      map.setView([f.lat, f.lng], Math.max(map.getZoom(), 18));
      openAssign({ lat: f.lat, lng: f.lng, acc: f.acc });
    } catch (e) { toast(geoErr(e), 5000); }
  });

  $('#btnTapMode').addEventListener('click', () => {
    tapMode = !tapMode;
    const b = $('#btnTapMode');
    b.setAttribute('aria-pressed', String(tapMode));
    b.textContent = `탭 배치: ${tapMode ? '켬' : '끔'}`;
    toast(tapMode ? '지도를 누르면 그 자리에 배치합니다. 배치 후 마커를 끌어 조정할 수 있습니다.' : '지도 탭 배치를 껐습니다.');
  });

  map.on('click', (e) => {
    if (mode !== 'editor' || !tapMode) return;
    if (map.getZoom() < MIN_PLACE_ZOOM) { toast('지도를 더 확대한 뒤 배치하세요.'); return; }
    openAssign({ lat: e.latlng.lat, lng: e.latlng.lng });
  });

  $('#btnUndo').addEventListener('click', () => {
    const prev = undoStack.pop();
    if (!prev) return;
    plan = JSON.parse(prev);
    store(LS.draft, plan);
    renderEditor();
    toast('되돌렸습니다.');
  });

  $('#btnNew').addEventListener('click', () => {
    if (!plan.items.length && !plan.title) return;
    const nextNo = plan.sharedNo ? plan.sharedNo + 1 : plan.no;
    commit(() => { plan = newPlan(nextNo); });
    toast('새로 작성합니다. 실수였다면 "되돌리기"를 누르세요.', 3500);
  });

  // ── 배치 입력 창 ──
  let assignCtx = null;

  function openAssign(ctx) {
    const it = ctx.item || null;
    assignCtx = { id: it ? it.id : null, lat: it ? it.lat : ctx.lat, lng: it ? it.lng : ctx.lng, m: it ? it.m : 0 };
    $('#assignTitle').textContent = it ? `${it.car} 배치 수정` : '순찰차 배치';
    $('#assignCar').value = it ? it.car : '';
    $('#assignTime').value = it ? it.time : '';
    $('#assignDesc').value = it ? it.desc : '';
    $('#assignMemo').value = it ? it.memo : '';
    $('#assignDelete').hidden = !it;

    const g = $('#assignGps');
    if (ctx.acc != null) {
      g.hidden = false;
      g.className = ctx.acc > GPS_WARN_M ? 'warn' : 'note';
      g.textContent = ctx.acc > GPS_WARN_M
        ? `GPS 오차 약 ±${Math.round(ctx.acc)}m — 저장 후 마커를 끌어 정확한 지점으로 조정하세요.`
        : `GPS 오차 약 ±${Math.round(ctx.acc)}m`;
    } else g.hidden = true;

    if (!it) {
      // 아직 배치되지 않은 첫 차량을 미리 선택
      const taken = new Set(plan.items.map((x) => norm(x.car)));
      const free = cars.find((c) => !taken.has(norm(c)));
      if (free) $('#assignCar').value = free;
    }
    renderAssignChips();
    renderMissionChips();
    openModal('#assignModal');
  }

  function renderAssignChips() {
    const cur = norm($('#assignCar').value);
    const taken = new Set(plan.items.filter((x) => x.id !== assignCtx.id).map((x) => norm(x.car)));
    $('#assignCarChips').innerHTML = cars.map((c) =>
      `<button type="button" class="chip${norm(c) === cur ? ' on' : ''}${taken.has(norm(c)) ? ' taken' : ''}" data-car="${esc(c)}">${esc(c)}</button>`).join('');
    const dup = cur && taken.has(cur);
    $('#assignDup').hidden = !dup;
    if (dup) $('#assignDup').textContent = '이미 배치된 차량입니다. 저장하면 기존 배치를 이 위치로 옮깁니다.';
  }

  function renderMissionChips() {
    $('#assignMission').innerHTML = MISSIONS.map((m, i) =>
      `<button type="button" class="chip${i === assignCtx.m ? ' on' : ''}" data-m="${i}" style="${i === assignCtx.m ? `background:${m.color};border-color:${m.color}` : ''}">${esc(m.name)}</button>`).join('');
  }

  $('#assignCarChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-car]');
    if (!b) return;
    $('#assignCar').value = b.dataset.car;
    renderAssignChips();
  });
  $('#assignCar').addEventListener('input', renderAssignChips);
  $('#assignMission').addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    assignCtx.m = Number(b.dataset.m);
    renderMissionChips();
  });
  $('#assignCancel').addEventListener('click', () => closeModal('#assignModal'));
  $('#assignModal').addEventListener('click', (e) => { if (e.target.id === 'assignModal') closeModal('#assignModal'); });

  $('#assignSave').addEventListener('click', () => {
    const car = $('#assignCar').value.trim().replace(/\s+/g, ' ');
    if (!car) { toast('차량 번호를 선택하거나 입력하세요.'); $('#assignCar').focus(); return; }
    const data = {
      car, m: assignCtx.m,
      time: $('#assignTime').value.trim(), desc: $('#assignDesc').value.trim(), memo: $('#assignMemo').value.trim(),
    };
    const ctx = assignCtx;
    commit(() => {
      // 같은 차량의 다른 배치는 제거(위치 이동으로 처리)
      plan.items = plan.items.filter((x) => x.id === ctx.id || norm(x.car) !== norm(car));
      const ex = plan.items.find((x) => x.id === ctx.id);
      if (ex) Object.assign(ex, data);
      else plan.items.push({ id: uid(), lat: ctx.lat, lng: ctx.lng, ...data });
    });
    closeModal('#assignModal');
    toast(`${car} 배치 완료`);
  });

  $('#assignDelete').addEventListener('click', () => {
    const id = assignCtx.id;
    const it = plan.items.find((x) => x.id === id);
    commit(() => { plan.items = plan.items.filter((x) => x.id !== id); });
    closeModal('#assignModal');
    toast(`${it ? it.car : ''} 배치를 삭제했습니다. (되돌리기 가능)`);
  });

  // ── 공유 ──
  let shareLink = '', shareMsg = '';

  $('#btnShare').addEventListener('click', () => {
    if (!plan.items.length) return;
    const d = new Date();
    $('#shareName').value = plan.title || `${d.getMonth() + 1}/${d.getDate()} 순찰차 배치`;
    $('#shareNo').value = plan.sharedNo && plan.dirty ? plan.sharedNo + 1 : plan.no;
    $('#shareValid').value = String(plan.valid ?? DEFAULT_VALID_H);
    $('#sharePwOn').checked = false; $('#sharePwBox').hidden = true; $('#sharePw').value = '';
    $('#shareForm').hidden = false; $('#shareResult').hidden = true;
    openModal('#shareModal');
  });
  $('#sharePwOn').addEventListener('change', (e) => {
    $('#sharePwBox').hidden = !e.target.checked;
    if (e.target.checked) $('#sharePw').focus();
  });
  $('#shareCancel').addEventListener('click', () => closeModal('#shareModal'));
  $('#shareClose').addEventListener('click', () => closeModal('#shareModal'));

  $('#shareMake').addEventListener('click', async () => {
    const title = $('#shareName').value.trim() || '순찰차 배치';
    const no = Math.max(1, Math.min(999, parseInt($('#shareNo').value, 10) || 1));
    const valid = parseInt($('#shareValid').value, 10) || 0;
    const pwOn = $('#sharePwOn').checked;
    const pw = $('#sharePw').value;
    if (pwOn && pw.length < 4) { toast('비밀번호를 4자 이상 입력하세요.'); $('#sharePw').focus(); return; }

    plan.title = title; plan.no = no; plan.at = Date.now(); plan.valid = valid;
    let hash;
    try { hash = await encodePlan(plan, pwOn ? pw : ''); } catch (e) { toast(e.message, 5000); return; }
    plan.dirty = false; plan.sharedNo = no;
    store(LS.draft, plan);
    renderEditor();

    shareLink = `${baseUrl()}#${hash}`;
    const lines = [`[순찰차 배치] ${title} (${no}차 지시)`,
      `발령 ${fmtTime(plan.at)}${valid ? ` · 유효 ~${fmtTime(plan.at + valid * 3600000)}` : ''} · ${plan.items.length}대`];
    if (!pwOn) {
      [...plan.items].sort((a, b) => a.car.localeCompare(b.car, 'ko', { numeric: true }))
        .forEach((it) => lines.push(`- ${it.car} ${mission(it.m).name}${it.desc ? ' / ' + it.desc : ''}`));
    } else {
      lines.push('※ 잠긴 지시입니다. 비밀번호는 별도로 전달합니다.');
    }
    lines.push('', '링크를 열고 자기 차량 번호를 검색 → 길안내를 누르세요.', shareLink);
    shareMsg = lines.join('\n');
    $('#shareMsg').value = shareMsg;
    $('#shareSend').hidden = !navigator.share;
    $('#shareForm').hidden = true; $('#shareResult').hidden = false;
  });

  $('#shareSend').addEventListener('click', async () => {
    try { await navigator.share({ text: shareMsg }); } catch (e) {
      if (e && e.name !== 'AbortError') toast('공유 창을 열 수 없습니다. "메시지 복사"를 사용하세요.');
    }
  });
  $('#shareCopy').addEventListener('click', async () => toast(await copyText(shareMsg) ? '메시지를 복사했습니다. 카카오톡에 붙여 넣으세요.' : '복사에 실패했습니다. 메시지 칸을 길게 눌러 복사하세요.'));
  $('#shareCopyLink').addEventListener('click', async () => toast(await copyText(shareLink) ? '링크를 복사했습니다.' : '복사에 실패했습니다.'));
  $('#shareOpen').addEventListener('click', () => { window.open(shareLink, '_blank', 'noopener'); });
  $('#shareQr').addEventListener('click', () => showQR(shareLink, `${plan.title} (${plan.no}차 지시)`));

  // ── QR 코드 (오프라인 라이브러리, 외부 서비스 없음) ──
  function showQR(link, caption) {
    if (typeof qrcode !== 'function') { toast('QR 기능을 불러오지 못했습니다.'); return; }
    let svg = null;
    for (const level of ['M', 'L']) {
      try {
        const q = qrcode(0, level);
        q.addData(link); q.make();
        svg = q.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
        break;
      } catch { /* 용량 초과 시 낮은 오류정정 단계로 재시도 */ }
    }
    if (!svg) { toast('배치 내용이 너무 길어 QR로 만들 수 없습니다. 링크로 공유하세요.', 4000); return; }
    $('#qrBox').innerHTML = svg;
    $('#qrCaption').textContent = caption || '';
    openModal('#qrModal');
  }
  $('#qrClose').addEventListener('click', () => closeModal('#qrModal'));
  $('#qrModal').addEventListener('click', (e) => { if (e.target.id === 'qrModal') closeModal('#qrModal'); });

  // ── 템플릿 ──
  const getTpls = () => { const t = load(LS.templates, []); return Array.isArray(t) ? t : []; };
  function renderTpls() {
    const list = getTpls();
    $('#tplSave').disabled = plan.items.length === 0;
    $('#tplList').innerHTML = list.length
      ? list.map((t) => `
        <li data-id="${esc(t.id)}">
          <div class="main">
            <div class="car">${esc(t.name)}</div>
            <div class="sub">${t.items.length}대 · 저장 ${esc(fmtTime(t.savedAt))}</div>
          </div>
          <div class="acts">
            <button type="button" class="btn" data-act="del">삭제</button>
            <button type="button" class="btn primary" data-act="load">불러오기</button>
          </div>
        </li>`).join('')
      : '<li class="empty">저장된 템플릿이 없습니다.</li>';
  }
  $('#btnTpl').addEventListener('click', () => {
    $('#tplName').value = plan.title || '';
    renderTpls();
    openModal('#tplModal');
  });
  $('#tplClose').addEventListener('click', () => closeModal('#tplModal'));
  $('#tplSave').addEventListener('click', () => {
    const name = $('#tplName').value.trim();
    if (!name) { toast('템플릿 이름을 입력하세요.'); $('#tplName').focus(); return; }
    if (!plan.items.length) return;
    const list = getTpls().filter((t) => t.name !== name);
    list.unshift({
      id: uid(), name, savedAt: Date.now(),
      items: plan.items.map(({ car, lat, lng, m, time, desc, memo }) => ({ car, lat, lng, m, time, desc, memo })),
    });
    store(LS.templates, list.slice(0, MAX_TEMPLATES));
    renderTpls();
    toast(`"${name}" 템플릿을 저장했습니다.`);
  });
  $('#tplList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    const li = e.target.closest('li[data-id]');
    if (!b || !li) return;
    const list = getTpls();
    const t = list.find((x) => x.id === li.dataset.id);
    if (!t) return;
    if (b.dataset.act === 'del') {
      store(LS.templates, list.filter((x) => x.id !== t.id));
      renderTpls();
      toast(`"${t.name}" 템플릿을 삭제했습니다.`);
      return;
    }
    commit(() => {
      plan.items = t.items.map((x) => ({ ...x, id: uid() }));
      if (!plan.title) plan.title = t.name;
    });
    closeModal('#tplModal');
    if (plan.items.length) map.fitBounds(L.latLngBounds(plan.items.map((x) => [x.lat, x.lng])), { padding: [50, 50], maxZoom: 17 });
    toast(`"${t.name}" 배치를 불러왔습니다. (되돌리기 가능)`, 3500);
  });

  // ═════════ 직원: 배치 확인 ═════════
  let shown = null;        // 링크에서 연 배치
  let selectedId = null;

  function renderViewer() {
    $('#hdrTitle').textContent = shown.title || '순찰차 배치';
    const exp = shown.valid && shown.at ? shown.at + shown.valid * 3600000 : 0;
    $('#hdrSub').textContent = `${shown.no}차 지시 · 발령 ${shown.at ? fmtTime(shown.at) : '-'}${exp ? ` · ~${fmtTime(exp)}` : ''} · ${shown.items.length}대`;
    const expired = exp && Date.now() > exp;
    $('#expiredBanner').hidden = !expired;
    if (expired) $('#expiredBanner').textContent = `⚠ 만료된 지시입니다 (${fmtTime(exp)} 만료). 최신 배치를 팀장에게 확인하세요.`;
    const ob = $('#oldBanner');
    ob.hidden = !olderThan;
    if (olderThan) ob.textContent = `⚠ 이전 지시입니다. 이 휴대폰에서 더 최신 지시(${olderThan.no}차, ${fmtTime(olderThan.at)} 발령)를 열었습니다. 최신 링크를 확인하세요.`;
    renderMarkersViewer();
    renderCarChips();
    renderCard();
  }

  // ── 이전 지시 경고: 같은 제목의 지시 중 가장 최신 것을 기억 ──
  let olderThan = null;
  function checkOrder(p) {
    const key = norm(p.title) || '-';
    const seen = load(LS.seen, {});
    const prev = seen && typeof seen === 'object' ? seen[key] : null;
    const newer = prev && (prev.no > p.no || (prev.no === p.no && prev.at > p.at));
    if (newer) return prev;
    const next = { ...(seen || {}), [key]: { no: p.no, at: p.at, t: Date.now() } };
    const keys = Object.keys(next).sort((a, b) => next[b].t - next[a].t);
    store(LS.seen, Object.fromEntries(keys.slice(0, 50).map((k) => [k, next[k]])));
    return null;
  }

  // ───────── 근접 정밀 안내 ─────────
  let guideOpen = false, compass = null, compassAt = 0, arrivedOnce = false, rafPending = false, wakeLock = null;

  function smoothAngle(prev, next, k) {
    const diff = ((next - prev + 540) % 360) - 180;
    return (prev + diff * k + 360) % 360;
  }
  function onOrient(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading; // iOS
    else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha;                                                 // Android
    if (h == null) return;
    const ang = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0);
    h = (h + ang + 360) % 360;
    compass = compass == null ? h : smoothAngle(compass, h, 0.25);
    compassAt = Date.now();
    if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; renderGuide(); }); }
  }
  // 반드시 버튼을 누른 직후(사용자 동작 안)에서 호출해야 iOS 권한 창이 뜬다.
  function startCompass() {
    if (typeof DeviceOrientationEvent === 'undefined') return;
    const attach = () => {
      if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrient);
      else window.addEventListener('deviceorientation', onOrient);
    };
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then((r) => { if (r === 'granted') attach(); }).catch(() => {});
    } else attach();
  }
  function stopCompass() {
    window.removeEventListener('deviceorientationabsolute', onOrient);
    window.removeEventListener('deviceorientation', onOrient);
    compass = null;
  }
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { /* 화면 켜짐 유지 미지원 */ }
  }
  document.addEventListener('visibilitychange', () => { if (guideOpen && document.visibilityState === 'visible') keepAwake(true); });

  function openGuide() {
    const it = shown && shown.items.find((x) => x.id === selectedId);
    if (!it) return;
    startCompass();
    startWatch(null);
    guideOpen = true; arrivedOnce = false;
    $('#gCar').textContent = it.car;
    $('#gDesc').textContent = it.desc || `${mission(it.m).name}${it.time ? ' · ' + it.time : ''}`;
    $('#guide').hidden = false;
    keepAwake(true);
    renderGuide();
  }
  function closeGuide() {
    guideOpen = false;
    $('#guide').hidden = true;
    stopCompass();
    keepAwake(false);
  }

  // 방향 기준: 이동 중(시속 약 11km 이상)이면 GPS 진행방향, 아니면 나침반, 둘 다 없으면 북쪽 기준
  function currentHeading() {
    if (me && me.speed > 3 && Number.isFinite(me.heading) && Date.now() - me.at < 5000) return { deg: me.heading, src: 'GPS 진행방향 기준' };
    if (compass != null && Date.now() - compassAt < 3000) return { deg: compass, src: '나침반 기준 (차량 안에서는 오차가 클 수 있음)' };
    return null;
  }

  function renderGuide() {
    if (!guideOpen) return;
    const it = shown && shown.items.find((x) => x.id === selectedId);
    if (!it) { closeGuide(); return; }
    const g = $('#guide');
    if (!me) {
      $('#gDist').textContent = '…';
      $('#gDir').textContent = '내 위치 확인 중';
      $('#gStatus').textContent = '실외에서 GPS 신호를 기다리는 중입니다.';
      $('#gNote').textContent = '';
      $('#gNav').hidden = true;
      return;
    }
    const d = haversine(me, it);
    const brg = bearing(me, it);
    const hd = currentHeading();
    const arrived = d <= arriveM;
    g.classList.toggle('arrived', arrived);
    $('#gCheck').hidden = !arrived;
    $('#gArrow').style.display = arrived ? 'none' : '';
    $('#gArrow').style.transform = `rotate(${hd ? brg - hd.deg : brg}deg)`;
    $('#gRose').style.transform = `rotate(${hd ? -hd.deg : 0}deg)`;
    $('#gDist').textContent = fmtDist(d);
    $('#gDir').textContent = arrived ? '배치 지점 도착' : `${dirName(brg)}쪽 (${Math.round(brg)}°)`;
    const poorGps = me.acc > Math.max(arriveM, GPS_WARN_M);
    $('#gStatus').textContent = arrived
      ? `반경 ${arriveM}m 안에 들어왔습니다.`
      : d > NEAR_M ? '아직 멀리 있습니다. 길안내 앱으로 이동한 뒤 사용하세요.' : '화살표 방향으로 이동하세요.';
    $('#gNote').textContent = (hd ? hd.src : '방향 센서 없음 — 빨간 N이 위쪽이 되도록 휴대폰을 북쪽으로 향하세요 (지도 기준)')
      + ` · GPS ±${Math.round(me.acc)}m` + (poorGps ? ' (오차가 커서 판정이 부정확할 수 있음)' : '');
    $('#gNav').hidden = d <= NEAR_M;
    $('#gNav').textContent = `${NAV[navApp].label} 길안내로 이동`;
    $('#gReport').textContent = arrived ? '도착 보고 보내기' : '현재 위치 보고';
    if (arrived && !arrivedOnce) {
      arrivedOnce = true;
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
  }

  function reportText(it) {
    const now = new Date();
    const d = me ? haversine(me, it) : null;
    const arrived = d != null && d <= arriveM;
    const lines = [
      `[${arrived ? '도착 보고' : '위치 보고'}] ${it.car} · ${pad(now.getHours())}:${pad(now.getMinutes())}`,
      `지시: ${shown.title || '순찰차 배치'} (${shown.no}차)`,
    ];
    if (it.desc) lines.push(`배치: ${it.desc}`);
    if (d == null) lines.push('현재 위치 미확인');
    else if (arrived) lines.push(`배치 지점 도착 (지점과 ${Math.round(d)}m, GPS ±${Math.round(me.acc)}m)`);
    else lines.push(`배치 지점까지 ${dirName(bearing(me, it))}쪽 ${fmtDist(d)} 이동 중 (GPS ±${Math.round(me.acc)}m)`);
    return lines.join('\n');
  }

  $('#gClose').addEventListener('click', closeGuide);
  $('#gNav').addEventListener('click', () => {
    const it = shown.items.find((x) => x.id === selectedId);
    if (it) startNav(navApp, it);
  });
  $('#gReport').addEventListener('click', async () => {
    const it = shown.items.find((x) => x.id === selectedId);
    if (!it) return;
    const text = reportText(it);
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    toast(await copyText(text) ? '보고 문구를 복사했습니다. 카카오톡에 붙여 넣으세요.' : '복사에 실패했습니다.', 3500);
  });

  function renderMarkersViewer() {
    markerLayer.clearLayers();
    shown.items.forEach((it) => {
      const state = !selectedId ? 'normal' : it.id === selectedId ? 'selected' : 'dim';
      L.marker([it.lat, it.lng], { icon: pinIcon(it, state), keyboard: false, zIndexOffset: state === 'selected' ? 1000 : 0 })
        .on('click', () => selectCar(it.id, true))
        .addTo(markerLayer);
    });
  }

  function renderCarChips() {
    const q = norm($('#carSearch').value);
    const list = [...shown.items]
      .sort((a, b) => a.car.localeCompare(b.car, 'ko', { numeric: true }))
      .filter((it) => !q || norm(it.car).includes(q));
    $('#carChips').innerHTML = list.length
      ? list.map((it) => `<button type="button" class="chip${it.id === selectedId ? ' on' : ''}" data-id="${esc(it.id)}">${esc(it.car)}</button>`).join('')
      : '<span class="note">일치하는 차량이 없습니다.</span>';
    return list;
  }

  function renderCard() {
    const card = $('#carCard');
    const it = shown && shown.items.find((x) => x.id === selectedId);
    if (!it) { card.hidden = true; return; }
    const ms = mission(it.m);
    const d = me ? haversine(me, it) : null;
    const arrived = d != null && d <= arriveM;
    const near = d != null && d <= NEAR_M;
    const dist = d == null ? '내 위치 확인 중…'
      : `현재 위치에서 ${dirName(bearing(me, it))}쪽 ${fmtDist(d)}` + (me.acc > GPS_WARN_M ? ` (GPS 오차 ±${Math.round(me.acc)}m)` : '');
    const order = [navApp, ...Object.keys(NAV).filter((k) => k !== navApp)];
    const navBtn = `<button type="button" class="btn block ${NAV[order[0]].cls || 'primary'}" data-nav="${order[0]}">${NAV[order[0]].label} 길안내 시작</button>`;
    const guideBtn = `<button type="button" class="btn block primary" data-act="guide">🧭 정밀 안내${arrived ? ' · 도착 보고' : ''}</button>`;
    card.innerHTML = `
      <div class="card-head">
        <span class="car">${esc(it.car)}</span>
        <span class="badge" style="background:${ms.color}">${esc(ms.name)}</span>
        ${it.time ? `<span class="card-line">${esc(it.time)}</span>` : ''}
        ${arrived ? '<span class="arrive-badge">✓ 도착</span>' : ''}
      </div>
      ${it.desc ? `<div class="card-line"><span class="k">위치</span>${esc(it.desc)}</div>` : ''}
      ${it.memo ? `<div class="card-line"><span class="k">메모</span>${esc(it.memo)}</div>` : ''}
      <div class="dist">${esc(dist)}</div>
      ${near && !arrived ? `<div class="near-hint">목표 ${NEAR_M}m 이내 — 정밀 안내로 정확한 지점을 찾으세요.</div>` : ''}
      ${near ? guideBtn + navBtn : navBtn}
      <div class="row wrap2">
        ${order.slice(1).map((k) => `<button type="button" class="btn" data-nav="${k}">${NAV[k].label}</button>`).join('')}
        ${near ? '' : '<button type="button" class="btn" data-act="guide">🧭 정밀 안내</button>'}
        <button type="button" class="btn" data-act="both">나와 함께 보기</button>
      </div>`;
    card.hidden = false;
  }

  function selectCar(id, fromMap) {
    const it = shown.items.find((x) => x.id === id);
    if (!it) return;
    selectedId = id;
    store(LS.myCar, it.car);
    renderMarkersViewer();
    renderCarChips();
    renderCard();
    if (!fromMap) map.setView([it.lat, it.lng], Math.max(map.getZoom(), 17));
    startWatch(null);
  }

  $('#carChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (b) selectCar(b.dataset.id);
  });
  $('#carSearch').addEventListener('input', () => {
    const list = renderCarChips();
    if (list.length === 1 && $('#carSearch').value.trim()) selectCar(list[0].id);
  });
  $('#carSearch').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const list = renderCarChips();
    if (list.length) { selectCar(list[0].id); e.target.blur(); } else toast('일치하는 차량이 없습니다.');
  });
  $('#carCard').addEventListener('click', (e) => {
    const it = shown.items.find((x) => x.id === selectedId);
    if (!it) return;
    const nb = e.target.closest('[data-nav]');
    if (nb) { startNav(nb.dataset.nav, it); return; }
    if (e.target.closest('[data-act="guide"]')) { openGuide(); return; }
    if (e.target.closest('[data-act="both"]')) {
      if (!me) { toast('내 위치 확인 중입니다. 잠시 후 다시 누르세요.'); startWatch(null); return; }
      map.fitBounds(L.latLngBounds([[it.lat, it.lng], [me.lat, me.lng]]), { padding: [50, 50], maxZoom: 18 });
    }
  });

  function fitAll() {
    if (!shown.items.length) return;
    map.fitBounds(L.latLngBounds(shown.items.map((x) => [x.lat, x.lng])), { padding: [50, 50], maxZoom: 17 });
  }
  $('#btnShowAll').addEventListener('click', fitAll);
  $('#btnViewerQr').addEventListener('click', () => showQR(location.href, `${shown.title} (${shown.no}차 지시)`));

  $('#btnEditCopy').addEventListener('click', () => {
    if (plan.items.length) store(LS.draftPrev, plan);
    plan = { ...newPlan(shown.no + 1), title: shown.title, valid: shown.valid || DEFAULT_VALID_H, items: shown.items.map((x) => ({ ...x, id: uid() })), dirty: true, sharedNo: shown.no };
    undoStack = [];
    store(LS.draft, plan);
    window.history.replaceState(null, '', baseUrl());
    enterEditor();
    toast(`이 배치를 불러왔습니다. 수정 후 ${plan.no}차 지시로 다시 공유하세요.`, 4000);
  });

  // ───────── 설정 ─────────
  $('#btnSettings').addEventListener('click', () => {
    $('#setCars').value = cars.join('\n');
    $('#setNav').value = navApp;
    $('#setMyCar').textContent = load(LS.myCar, '') || '-';
    $('#setTheme').value = theme;
    $('#setArrive').value = String(arriveM);
    fillHome(homeView());
    renderInstall();
    openModal('#settingsModal');
  });
  $('#setCancel').addEventListener('click', () => closeModal('#settingsModal'));
  $('#setMyCarClear').addEventListener('click', () => {
    localStorage.removeItem(LS.myCar);
    $('#setMyCar').textContent = '-';
  });
  // ── 지도 시작 위치 ──
  function fillHome(h) {
    $('#homeCoord').value = h ? `${h.lat.toFixed(5)}, ${h.lng.toFixed(5)}` : '';
    $('#homeZoom').value = String(h ? Math.min(18, Math.max(13, Math.round(h.z))) : 16);
    $('#homeInfo').textContent = h ? '지정됨 — 앱을 열면 이 위치에서 시작합니다.' : '미지정 — 마지막으로 본 위치에서 시작합니다.';
  }
  // "37.5665, 126.978" / "37.5665 126.978" 형식 허용, 위도·경도를 바꿔 쓴 경우(한국 기준) 자동 교정
  function parseCoord(text) {
    const nums = String(text).match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length !== 2) return null;
    let lat = Number(nums[0]), lng = Number(nums[1]);
    if (Math.abs(lat) > 90 && Math.abs(lng) <= 90) [lat, lng] = [lng, lat];
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
  }
  $('#homeFromMap').addEventListener('click', () => {
    const c = map.getCenter();
    $('#homeCoord').value = `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`;
    $('#homeZoom').value = String(Math.min(18, Math.max(13, map.getZoom())));
    $('#homeInfo').textContent = '지금 화면 중앙으로 지정합니다. "저장"을 눌러야 적용됩니다.';
  });
  $('#homeClear').addEventListener('click', () => {
    $('#homeCoord').value = '';
    $('#homeInfo').textContent = '지정을 해제합니다. "저장"을 눌러야 적용됩니다.';
  });

  $('#setSave').addEventListener('click', () => {
    const homeText = $('#homeCoord').value.trim();
    let home = null;
    if (homeText) {
      home = parseCoord(homeText);
      if (!home) { toast('시작 위치 좌표 형식이 올바르지 않습니다. 예: 37.56650, 126.97800', 4000); $('#homeCoord').focus(); return; }
      home.z = parseInt($('#homeZoom').value, 10) || 16;
    }
    const prevHome = homeView();
    const homeChanged = JSON.stringify(prevHome) !== JSON.stringify(home);
    if (home) store(LS.home, home); else localStorage.removeItem(LS.home);
    if (home && homeChanged && mode === 'editor') map.setView([home.lat, home.lng], home.z);
    const outside = home && (home.lat < 33 || home.lat > 39 || home.lng < 124 || home.lng > 132);

    const list = $('#setCars').value.split(/[\n,]+/).map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
    const seen = new Set();
    cars = list.filter((c) => (seen.has(norm(c)) ? false : seen.add(norm(c)))).slice(0, 60);
    if (!cars.length) cars = DEFAULT_CARS.slice();
    navApp = $('#setNav').value;
    theme = $('#setTheme').value;
    arriveM = parseInt($('#setArrive').value, 10) || DEFAULT_ARRIVE_M;
    store(LS.arrive, arriveM);
    store(LS.cars, cars); store(LS.nav, navApp); store(LS.theme, theme);
    applyTheme();
    closeModal('#settingsModal');
    if (mode === 'viewer') { renderCard(); renderGuide(); }
    toast(outside ? '저장했습니다. 단, 시작 위치가 국내 범위를 벗어났습니다. 좌표를 확인하세요.' : '설정을 저장했습니다.', outside ? 4500 : 2800);
  });

  // ───────── 화면 전환 ─────────
  function enterEditor() {
    mode = 'editor';
    shown = null; selectedId = null;
    $('#viewerPanel').hidden = true;
    $('#editorPanel').hidden = false;
    $('#crosshair').hidden = false;
    renderEditor();
    updateZoomGuard();
  }

  async function enterViewer(h) {
    mode = 'viewer';
    $('#editorPanel').hidden = true;
    $('#crosshair').hidden = true;
    $('#zoomHint').hidden = true;
    $('#viewerPanel').hidden = false;
    $('#hdrTitle').textContent = '배치 지시 여는 중…';
    $('#hdrSub').textContent = '';

    try {
      if (h.startsWith('1e')) shown = await askPassword(h);
      else shown = await decodePlan(h, '');
    } catch (e) {
      $('#hdrTitle').textContent = '링크를 열 수 없습니다';
      $('#hdrSub').textContent = '링크가 잘렸거나 손상되었습니다. 팀장에게 다시 요청하세요.';
      $('#viewerPanel').hidden = true;
      return;
    }

    olderThan = checkOrder(shown);
    const my = norm(load(LS.myCar, ''));
    const mine = my && shown.items.find((x) => norm(x.car) === my);
    renderViewer();
    if (mine) selectCar(mine.id);
    else { fitAll(); setTimeout(() => $('#carSearch').focus(), 300); }
  }

  function askPassword(h) {
    return new Promise((resolve) => {
      openModal('#pwModal');
      $('#pwErr').hidden = true;
      const input = $('#pwInput');
      input.value = ''; setTimeout(() => input.focus(), 100);
      const tryOpen = async () => {
        $('#pwOk').disabled = true;
        try {
          const p = await decodePlan(h, input.value);
          closeModal('#pwModal');
          $('#pwOk').removeEventListener('click', tryOpen);
          input.removeEventListener('keydown', onKey);
          resolve(p);
        } catch {
          $('#pwErr').hidden = false;
          input.select();
        } finally { $('#pwOk').disabled = false; }
      };
      const onKey = (e) => { if (e.key === 'Enter') tryOpen(); };
      $('#pwOk').addEventListener('click', tryOpen);
      input.addEventListener('keydown', onKey);
    });
  }

  // ───────── 야간 모드 ─────────
  let theme = load(LS.theme, 'auto');
  const darkMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const isNight = () => theme === 'night' || (theme === 'auto' && !!(darkMq && darkMq.matches));
  function applyTheme() {
    document.body.classList.toggle('night', isNight());
    $('#btnNight').setAttribute('aria-pressed', String(isNight()));
  }
  if (darkMq && darkMq.addEventListener) darkMq.addEventListener('change', applyTheme);
  $('#btnNight').addEventListener('click', () => {
    theme = isNight() ? 'day' : 'night';
    store(LS.theme, theme);
    applyTheme();
    toast(theme === 'night' ? '야간 모드' : '주간 모드', 1200);
  });
  applyTheme();

  // ───────── 홈 화면 설치 (PWA) ─────────
  let installEvt = null;
  const standalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  window.addEventListener('appinstalled', () => { installEvt = null; toast('홈 화면에 설치되었습니다.'); });
  function renderInstall() {
    const box = $('#installBox');
    if (standalone()) { box.innerHTML = '<p class="note install-ok">설치된 앱으로 실행 중입니다.</p>'; return; }
    if (installEvt) {
      box.innerHTML = '<button id="installBtn" class="btn primary block" type="button">홈 화면에 앱 설치</button>';
      $('#installBtn').addEventListener('click', async () => {
        installEvt.prompt();
        try { await installEvt.userChoice; } catch { /* 취소 */ }
        installEvt = null; renderInstall();
      });
      return;
    }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    box.innerHTML = `<p class="note">${ios
      ? 'Safari 하단의 공유 버튼(□↑) → "홈 화면에 추가"를 누르세요.'
      : '브라우저 메뉴(⋮) → "홈 화면에 추가" 또는 "앱 설치"를 누르세요. 카카오톡 안에서는 설치할 수 없으니 Chrome·삼성 인터넷으로 여세요.'}</p>`;
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { /* 오프라인 기능만 비활성 */ }); });
  }

  window.addEventListener('hashchange', () => location.reload());

  const h = location.hash.slice(1);
  if (h) enterViewer(h); else enterEditor();
})();
