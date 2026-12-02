/* ============================================================
   GeoPWA UTXJ — Geolocation API + Leaflet + Service Worker
   ============================================================ */

const $ = (id) => document.getElementById(id);

const panel      = $('panel');
const elMapa     = $('mapa');
const btnUbicar  = $('btn-ubicar');
const btnSeguir  = $('btn-seguir');
const btnVibrar  = $('btn-vibrar');
const btnCentrar = $('btn-centrar');
const btnInstalar = $('btn-instalar');
const elLat      = $('lat');
const elLon      = $('lon');
const elEstado   = $('estado');
const elPill     = $('pill-texto');
const elBarra    = $('barra');

// Opciones de precisión (Paso 6)
const OPCIONES_GPS = {
  enableHighAccuracy: true, // usa el chip GPS
  timeout: 15000,           // máximo 15 s para responder
  maximumAge: 0             // no usar posiciones en caché
};

const UTXJ = [20.2755, -97.9597]; // vista inicial del mapa

let map = null;
let marcador = null;
let circulo = null;
let ultima = null;           // última posición [lat, lon]
let watchId = null;          // id del seguimiento continuo
let siguiendoVista = true;   // el mapa sigue al usuario hasta que lo arrastra

/* ---------- Proveedor de teselas ----------
   Por defecto usa OpenStreetMap (no requiere key).
   Si prefieres el estilo Voyager de CARTO, pide una key gratis en
   https://carto.com/basemaps/apikey y pégala aquí abajo.
   ----------------------------------------------------------- */
const CARTO_KEY = '';

function crearCapaBase() {
  if (CARTO_KEY) {
    return L.tileLayer(
      'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=' + CARTO_KEY,
      {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
      }
    );
  }
  return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  });
}

/* ---------- Mapa ---------- */

if (typeof L === 'undefined') {
  ponerEstado('error', 'Sin acceso', 'No se pudo cargar el mapa. Conéctate a internet y recarga la página.');
} else {
  map = L.map('mapa', { zoomControl: false, attributionControl: false }).setView(UTXJ, 14);
  L.control.zoom({ position: 'topright' }).addTo(map);
  L.control.attribution({ position: 'topleft', prefix: '<a href="https://leafletjs.com">Leaflet</a>' }).addTo(map);

  crearCapaBase().addTo(map);

  // Si el usuario arrastra el mapa, dejamos de recentrar solos
  map.on('dragstart', () => { siguiendoVista = false; });
}

/* ---------- Utilidades de interfaz ---------- */

const TEXTOS_PILL = {
  idle:  'Sin ubicación',
  busy:  'Buscando señal…',
  fix:   'Ubicación fijada',
  live:  'Siguiendo tu ruta',
  error: 'Sin acceso'
};

function ponerEstado(estado, pill, mensaje) {
  panel.dataset.estado = estado;
  elPill.textContent = pill || TEXTOS_PILL[estado];
  if (mensaje !== undefined) elEstado.textContent = mensaje;
}

function formatear(valor, positivo, negativo) {
  return `${Math.abs(valor).toFixed(5)}°<small>${valor >= 0 ? positivo : negativo}</small>`;
}

function mostrarPrecision(metros) {
  const calidad = metros <= 15 ? 'alta' : metros <= 60 ? 'media' : 'baja';
  panel.dataset.calidad = calidad;
  elBarra.style.width = Math.max(6, 100 - Math.min(metros, 200) / 2) + '%';
  return calidad;
}

// Desplazamiento para que el punto quede visible junto al panel
function desplazamiento() {
  const r = panel.getBoundingClientRect();
  return r.width > innerWidth * 0.8 ? [0, r.height / 2] : [-(r.right / 2), 0];
}

function centrar(zoom) {
  if (!map || !ultima) return;
  const z = zoom || Math.max(map.getZoom(), 16);
  const [dx, dy] = desplazamiento();
  const centro = map.unproject(map.project(ultima, z).add([dx, dy]), z);
  map.setView(centro, z, { animate: true });
}

/* ---------- Mostrar una posición ---------- */

function mostrarPosicion(pos) {
  const { latitude, longitude, accuracy } = pos.coords;
  ultima = [latitude, longitude];

  elLat.innerHTML = formatear(latitude, 'N', 'S');
  elLon.innerHTML = formatear(longitude, 'E', 'O');

  const calidad = mostrarPrecision(accuracy);
  const etiqueta = { alta: 'alta', media: 'media', baja: 'baja' }[calidad];
  const enRuta = watchId !== null;

  ponerEstado(
    enRuta ? 'live' : 'fix',
    null,
    `Precisión ${etiqueta}: ±${Math.round(accuracy)} m`
  );
  btnCentrar.hidden = false;

  if (!map) return;

  if (!marcador) {
    marcador = L.marker(ultima, {
      icon: L.divIcon({ className: '', html: '<div class="yo"><i></i></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
      keyboard: false
    }).addTo(map);
    circulo = L.circle(ultima, {
      radius: accuracy, color: '#2B4BFF', weight: 1, fillColor: '#2B4BFF', fillOpacity: 0.12
    }).addTo(map);
  } else {
    marcador.setLatLng(ultima);
    circulo.setLatLng(ultima).setRadius(accuracy);
  }

  elMapa.classList.toggle('siguiendo', enRuta);

  if (siguiendoVista) centrar();
}

/* ---------- Paso 6: errores ---------- */

function manejarError(err) {
  const mensajes = {
    1: 'Permiso denegado. Activa la ubicación del sitio en tu navegador y del teléfono, y vuelve a intentar.',
    2: 'No hay señal de GPS ni de red. Sal a un lugar abierto e intenta de nuevo.',
    3: 'La búsqueda tardó demasiado. Intenta de nuevo.'
  };
  ponerEstado('error', null, mensajes[err.code] || ('Error: ' + err.message));

  // Si se denegó el permiso, detener el seguimiento para no repetir el error
  if (err.code === 1 && watchId !== null) detenerSeguimiento();
}

function soportaGeolocalizacion() {
  // Paso 4.1: validar soporte
  if (!('geolocation' in navigator)) {
    ponerEstado('error', null, 'Este navegador no soporta geolocalización.');
    return false;
  }
  return true;
}

/* ---------- Paso 5: obtener ubicación una vez ---------- */

btnUbicar.addEventListener('click', () => {
  if (!soportaGeolocalizacion()) return;
  siguiendoVista = true;
  ponerEstado('busy', null, 'Pidiendo tu ubicación al dispositivo…');
  navigator.geolocation.getCurrentPosition(mostrarPosicion, manejarError, OPCIONES_GPS);
});

btnCentrar.addEventListener('click', () => {
  siguiendoVista = true;
  centrar();
});

/* ---------- Reto: watchPosition() ---------- */

function detenerSeguimiento() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  btnSeguir.classList.remove('activo');
  btnSeguir.setAttribute('aria-pressed', 'false');
  btnSeguir.querySelector('span').textContent = 'Seguir mi ruta';
  elMapa.classList.remove('siguiendo');
}

btnSeguir.addEventListener('click', () => {
  if (!soportaGeolocalizacion()) return;

  if (watchId === null) {
    siguiendoVista = true;
    ponerEstado('busy', null, 'Esperando la primera lectura…');
    watchId = navigator.geolocation.watchPosition(mostrarPosicion, manejarError, OPCIONES_GPS);
    btnSeguir.classList.add('activo');
    btnSeguir.setAttribute('aria-pressed', 'true');
    btnSeguir.querySelector('span').textContent = 'Dejar de seguir';
  } else {
    detenerSeguimiento();
    ponerEstado(ultima ? 'fix' : 'idle', null, 'Seguimiento detenido.');
  }
});

/* ---------- Vibration API ---------- */

btnVibrar.addEventListener('click', () => {
  if ('vibrate' in navigator) {
    navigator.vibrate([200, 100, 200, 100, 400]);
    elEstado.textContent = 'Vibración enviada.';
  } else {
    ponerEstado('error', null, 'Este dispositivo no permite vibrar desde el navegador (escritorio o iPhone).');
  }
});

/* ---------- Instalación como app ---------- */

let eventoInstalar = null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  eventoInstalar = e;
  btnInstalar.hidden = false;
});

btnInstalar.addEventListener('click', async () => {
  if (!eventoInstalar) return;
  eventoInstalar.prompt();
  await eventoInstalar.userChoice;
  eventoInstalar = null;
  btnInstalar.hidden = true;
});

window.addEventListener('appinstalled', () => { btnInstalar.hidden = true; });

/* ---------- Paso 7: registrar el Service Worker ---------- */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then(() => console.log('Service Worker registrado'))
      .catch((e) => console.error('Error al registrar SW:', e));
  });
}
