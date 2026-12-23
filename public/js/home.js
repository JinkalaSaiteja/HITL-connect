// Main page: check in / check out only, with the 100 m geofence map.
import { api, h, state, toast, run, card, time, hours } from './core.js';
import { scanFace } from './face.js';

function metres(a, b, c, d) {
  const r = Math.PI / 180;
  const x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return Math.round(12742000 * Math.asin(Math.sqrt(x)));
}

export async function home(root) {
  let data = await api('/attendance/today');
  let position = null;
  let watch = null;
  let timer = null;
  const skew = new Date(data.now.replace(' ', 'T')) - Date.now();

  const clock = h('div', { class: 'clock' });
  const day = h('div', { class: 'muted' });
  const orb = h('button', { class: 'orb', type: 'button' });
  const hint = h('div', { class: 'muted small', 'aria-live': 'polite' });
  const times = h('div', { class: 'times' });
  const where = h('div', { class: 'row spread' });
  const mapEl = h('div', { class: 'map', role: 'img', 'aria-label': 'Office geofence map' });

  const first = state.me.name.split(' ')[0];
  const hr = new Date().getHours();
  root.append(h('div', { class: 'home' },
    card(h('h1', {}, `Good ${hr < 12 ? 'morning' : hr < 17 ? 'afternoon' : 'evening'}, ${first}`), h('div', {}, clock, day), orb, hint, times),
    card(where, mapEl)));
  root.querySelectorAll('.card')[0].classList.add('punch');
  root.querySelectorAll('.card')[1].classList.add('mapcard');

  function paint() {
    const r = data.record;
    const next = !r ? 'in' : !r.check_out ? 'out' : null;
    orb.textContent = next === 'in' ? 'Check in' : next === 'out' ? 'Check out' : 'Done for today';
    orb.className = `orb ${next === 'out' ? 'out' : ''}`;
    orb.disabled = !next;
    hint.textContent = state.me.face !== 'approved'
      ? (state.me.face === 'pending' ? 'Your face registration is waiting for approval.' : 'Register your face first: open the menu, then My Profile.')
      : next ? 'Tap the button, then look at the camera.' : 'See you tomorrow.';
    times.replaceChildren(...[['Checked in', time(r?.check_in)], ['Checked out', time(r?.check_out)], ['Worked', r?.check_out ? hours(r.worked_minutes) : '-']]
      .map(([k, v]) => h('div', {}, h('b', {}, v), h('span', { class: 'muted small' }, k))));
  }

  let map; let dot; let fitted = false;
  const office = data.office;
  if (office) {
    map = L.map(mapEl, { zoomControl: true }).setView([office.lat, office.lng], 17);
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
    L.circle([office.lat, office.lng], { radius: office.radius_m, color: '#c8102e', weight: 2, fillOpacity: 0.12 }).addTo(map);
    L.circleMarker([office.lat, office.lng], { radius: 6, color: '#c8102e', fillOpacity: 1 }).addTo(map).bindTooltip(office.name);
    setTimeout(() => map.invalidateSize(), 50);
  }

  function showPosition(message) {
    const status = (text, cls) => h('span', { class: `pill ${cls}` }, text);
    const label = h('b', {}, data.remote ? (data.remote === 'WFH' ? 'Work from home approved today' : 'On-duty approved today') : office?.name || 'No office assigned');
    let badge = status(message || 'Finding your location…', 'warn');
    if (position && office) {
      const dist = metres(position.lat, position.lng, office.lat, office.lng);
      if (data.remote) badge = status('Geofence not required', 'ok');
      else if (position.accuracy > data.maxAccuracy) badge = status(`Weak GPS ±${Math.round(position.accuracy)} m`, 'warn');
      else badge = dist <= office.radius_m ? status(`Inside zone · ${dist} m`, 'ok') : status(`Outside zone · ${dist} m`, 'bad');
    }
    if (message) {
      const retry = h('button', { type: 'button', class: 'btn alt sm', onclick: () => startLocation(true) }, 'Retry location');
      where.replaceChildren(label, h('div', { class: 'row' }, badge, retry));
    } else {
      where.replaceChildren(label, badge);
    }
  }

  orb.addEventListener('click', () => run(orb, async () => {
    const direction = data.record ? 'check-out' : 'check-in';
    if (!data.remote && !position) throw new Error('Waiting for your location. Allow location access and try again');
    const scan = await scanFace(direction === 'check-in' ? 'Verify your face to check in' : 'Verify your face to check out');
    if (!scan) return;
    data = await api(`/attendance/${direction}`, { ...scan, ...(position || {}) });
    toast(direction === 'check-in' ? (data.record.late_minutes ? `Checked in, ${data.record.late_minutes} min late` : 'Checked in. Have a great day!') : 'Checked out. Well done today!', 'ok');
    paint();
  }).then(paint));

  const startLocation = (retry = false) => {
    if (!navigator.geolocation) {
      showPosition('Location is unavailable');
      return;
    }
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    if (retry) {
      navigator.geolocation.getCurrentPosition(
        () => startLocation(false),
        (error) => showPosition(locationError(error)),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
      return;
    }
    watch = navigator.geolocation.watchPosition((p) => {
      position = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
      if (map) {
        dot ||= L.circleMarker([position.lat, position.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#1463ff', fillOpacity: 1 }).addTo(map).bindTooltip('You');
        dot.setLatLng([position.lat, position.lng]);
        if (!fitted) { map.fitBounds(L.latLngBounds([[position.lat, position.lng], [office.lat, office.lng]]).pad(0.6), { maxZoom: 17 }); fitted = true; }
      }
      showPosition();
    }, (error) => showPosition(locationError(error)), { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  };

  const locationError = (error) => error.code === 1
    ? 'Location blocked'
    : error.code === 2
      ? 'Location unavailable'
      : 'Location timed out';

  startLocation();

  const tick = () => {
    const now = new Date(Date.now() + skew);
    clock.textContent = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    day.textContent = now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  };
  tick();
  timer = setInterval(tick, 1000);
  paint();
  showPosition();

  return () => { clearInterval(timer); if (watch !== null) navigator.geolocation.clearWatch(watch); map?.remove(); };
}
