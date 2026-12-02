/* ============================================================
   GeoPWA UTXJ — Geolocation API + Leaflet + Rutas + Service Worker
   ============================================================ */

const $ = (id) => document.getElementById(id);

const panel       = $('panel');
const elMapa      = $('mapa');
const btnUbicar   = $('btn-ubicar');
const btnSeguir   = $('btn-seguir');
const btnVibrar   = $('btn-vibrar');
const btnCentrar  = $('btn-centrar');
const btnInstalar = $('btn-instalar');
const elLat       = $('lat');
const elLon       = $('lon');
const elEstado    = $('estado');
const elPill      = $('pill-texto');
const elBarra     = $('barra');

// Buscador y ruta
const formBuscar   = $('buscador');
const inputBuscar  = $('q');
const btnBuscar    = $('btn-buscar');
const listaResult  = $('resultados');
const bloqueRuta   = $('ruta');
const elRutaDest   = $('ruta-destino');
const elRutaResumen = $('ruta-resumen');
const elPasos      = $('pasos');
const btnQuitar    = $('btn-quitar');
const grupoModos   = $('modos');

// Opciones de precisión (Paso 6)
const OPCIONES_GPS = {
  enableHighAccuracy: true, // usa el chip GPS
  timeout: 15000,           // máximo 15 s para responder
  maximumAge: 0             // no usar posiciones en caché
};

const UTXJ = [20.2755, -97.9597]; // vista inicial del mapa

// Servidores de rutas (OSRM, demo gratuita de FOSSGIS). Uso razonable: máx. 1 petición/s.
const SERVIDORES_RUTA = {
  foot: 'https://routing.openstreetmap.de/routed-foot',
  bike: 'https://routing.openstreetmap.de/routed-bike',
  car:  'https://routing.openstreetmap.de/routed-car'
};
const RADIO_LLEGADA = 30;        // metros para considerar "llegaste"
const REINTENTO_RUTA_MS = 20000; // recalcular como máximo cada 20 s al seguir
const REINTENTO_RUTA_M  = 25;    // y solo si te moviste al menos 25 m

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

/* ---------- Estado de la app ---------- */

let map = null;
let marcador = null;
let circulo = null;
let ultima = null;           // última posición [lat, lon]
let watchId = null;          // id del seguimiento continuo
let siguiendoVista = true;   // el mapa sigue al usuario hasta que lo arrastra

let destino = null;          // [lat, lon]
let marcadorDestino = null;
let capaRuta = null;
let modo = 'foot';
let llego = false;
let pedidoRuta = 0;          // para ignorar respuestas viejas
let rutaT = 0;               // cuándo se calculó la última ruta
let rutaPos = null;          // desde dónde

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

  // Tocar el mapa fija el destino en ese punto
  map.on('click', (e) => {
    ocultarResultados();
    fijarDestino([e.latlng.lat, e.latlng.lng], 'Punto en el mapa');
  });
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

// Márgenes para que una ruta completa quepa en la parte visible del mapa
function opcionesAjuste() {
  const r = panel.getBoundingClientRect();
  if (r.width > innerWidth * 0.8) {
    return { paddingTopLeft: [30, 90], paddingBottomRight: [30, r.height + 30], maxZoom: 17 };
  }
  return { paddingTopLeft: [r.right + 30, 90], paddingBottomRight: [30, 30], maxZoom: 17 };
}

function centrar(zoom) {
  if (!map || !ultima) return;
  const z = zoom || Math.max(map.getZoom(), 16);
  const [dx, dy] = desplazamiento();
  const centro = map.unproject(map.project(ultima, z).add([dx, dy]), z);
  map.setView(centro, z, { animate: true });
}

function distanciaTxt(m) {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

function duracionTxt(s) {
  const min = Math.round(s / 60);
  if (min < 1) return 'menos de 1 min';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/* ---------- Mostrar una posición ---------- */

function mostrarPosicion(pos) {
  const { latitude, longitude, accuracy } = pos.coords;
  ultima = [latitude, longitude];

  elLat.innerHTML = formatear(latitude, 'N', 'S');
  elLon.innerHTML = formatear(longitude, 'E', 'O');

  const calidad = mostrarPrecision(accuracy);
  const enRuta = watchId !== null;

  ponerEstado(enRuta ? 'live' : 'fix', null, `Precisión ${calidad}: ±${Math.round(accuracy)} m`);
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

  if (destino) revisarDestino();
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

function vibrar(patron) {
  if ('vibrate' in navigator) { navigator.vibrate(patron); return true; }
  return false;
}

btnVibrar.addEventListener('click', () => {
  if (vibrar([200, 100, 200, 100, 400])) {
    elEstado.textContent = 'Vibración enviada.';
  } else {
    ponerEstado('error', null, 'Este dispositivo no permite vibrar desde el navegador (escritorio o iPhone).');
  }
});

/* ============================================================
   Destino y ruta
   ============================================================ */

/* ---------- Buscar un lugar (Nominatim / OpenStreetMap) ---------- */

function ocultarResultados() {
  listaResult.hidden = true;
  listaResult.replaceChildren();
}

function nota(texto) {
  const li = document.createElement('li');
  const p = document.createElement('p');
  p.className = 'nota';
  p.textContent = texto;
  li.appendChild(p);
  listaResult.replaceChildren(li);
  listaResult.hidden = false;
}

formBuscar.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = inputBuscar.value.trim();
  if (!q) return;

  inputBuscar.blur();
  btnBuscar.disabled = true;
  nota('Buscando…');

  // Sesgo suave hacia donde estás (o hacia lo que ves en el mapa)
  const [lat, lon] = ultima || (map ? [map.getCenter().lat, map.getCenter().lng] : UTXJ);
  const caja = [lon - 0.5, lat + 0.5, lon + 0.5, lat - 0.5].join(',');
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=es'
            + `&viewbox=${caja}&q=${encodeURIComponent(q)}`;

  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const datos = await resp.json();

    if (!datos.length) { nota('No encontré ese lugar. Prueba con más detalles (calle, colonia, ciudad).'); return; }

    listaResult.replaceChildren();
    datos.forEach((d) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = d.display_name;
      b.addEventListener('click', () => {
        const nombre = d.display_name.split(',').slice(0, 2).join(',').trim();
        ocultarResultados();
        inputBuscar.value = nombre;
        fijarDestino([parseFloat(d.lat), parseFloat(d.lon)], nombre);
      });
      li.appendChild(b);
      listaResult.appendChild(li);
    });
    listaResult.hidden = false;
  } catch (err) {
    nota('No se pudo buscar. Revisa tu conexión e intenta de nuevo.');
  } finally {
    btnBuscar.disabled = false;
  }
});

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') ocultarResultados(); });

/* ---------- Fijar / quitar destino ---------- */

function fijarDestino(punto, nombre) {
  if (!map) return;
  destino = punto;
  llego = false;

  if (marcadorDestino) marcadorDestino.setLatLng(punto);
  else {
    marcadorDestino = L.marker(punto, {
      icon: L.divIcon({ className: '', html: '<div class="meta"><i></i></div>', iconSize: [28, 28], iconAnchor: [14, 30] }),
      keyboard: false
    }).addTo(map);
  }

  elRutaDest.textContent = nombre;
  elRutaResumen.textContent = 'Calculando ruta…';
  elPasos.replaceChildren();
  bloqueRuta.hidden = false;
  panel.classList.add('con-ruta');

  if (ultima) {
    calcularRuta(true);
  } else {
    // Primero necesitamos saber dónde estás
    if (!soportaGeolocalizacion()) return;
    ponerEstado('busy', null, 'Buscando tu ubicación para trazar la ruta…');
    navigator.geolocation.getCurrentPosition((pos) => {
      mostrarPosicion(pos);
      calcularRuta(true);
    }, (err) => {
      manejarError(err);
      elRutaResumen.textContent = 'Necesito tu ubicación para trazar la ruta.';
    }, OPCIONES_GPS);
  }
}

function quitarDestino() {
  destino = null;
  pedidoRuta++; // invalida cualquier cálculo en curso
  if (capaRuta) { map.removeLayer(capaRuta); capaRuta = null; }
  if (marcadorDestino) { map.removeLayer(marcadorDestino); marcadorDestino = null; }
  bloqueRuta.hidden = true;
  panel.classList.remove('con-ruta');
  inputBuscar.value = '';
  ultima && siguiendoVista && centrar();
}

btnQuitar.addEventListener('click', quitarDestino);

grupoModos.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-modo]');
  if (!b || b.dataset.modo === modo) return;
  modo = b.dataset.modo;
  grupoModos.querySelectorAll('button').forEach((x) =>
    x.setAttribute('aria-pressed', String(x === b)));
  if (destino) calcularRuta(true);
});

/* ---------- Calcular la ruta (OSRM) ---------- */

async function calcularRuta(ajustar) {
  if (!map || !destino || !ultima) return;

  const mio = ++pedidoRuta;
  rutaT = Date.now();
  rutaPos = ultima;

  const [a, b] = ultima;
  const [c, d] = destino;
  // OSRM espera longitud,latitud. El segmento "driving" del URL es fijo en ese servidor;
  // el medio real lo decide el servidor (routed-foot / routed-bike / routed-car).
  const url = `${SERVIDORES_RUTA[modo]}/route/v1/driving/${b},${a};${d},${c}`
            + '?overview=full&geometries=geojson&steps=true';

  try {
    const resp = await fetch(url);
    const datos = await resp.json();
    if (mio !== pedidoRuta) return; // llegó tarde: ya hay otro cálculo o se quitó el destino

    if (datos.code !== 'Ok' || !datos.routes || !datos.routes.length) {
      throw new Error(datos.code || 'sin ruta');
    }

    const ruta = datos.routes[0];
    dibujarRuta(ruta.geometry);
    elRutaResumen.textContent = `${distanciaTxt(ruta.distance)} · ${duracionTxt(ruta.duration)}`;
    listarPasos(ruta.legs[0].steps);

    if (ajustar) {
      siguiendoVista = false;
      map.fitBounds(L.geoJSON(ruta.geometry).getBounds(), opcionesAjuste());
    }
  } catch (err) {
    if (mio !== pedidoRuta) return;
    elRutaResumen.textContent = 'No se pudo calcular la ruta. Revisa tu conexión o prueba otro medio.';
  }
}

function dibujarRuta(geometria) {
  if (capaRuta) map.removeLayer(capaRuta);
  capaRuta = L.layerGroup([
    L.geoJSON(geometria, { style: { color: '#ffffff', weight: 10, opacity: 0.9 } }),  // contorno
    L.geoJSON(geometria, { style: { color: '#2B4BFF', weight: 6, opacity: 1 } })      // línea
  ]).addTo(map);
}

/* ---------- Indicaciones en español ---------- */

const DIRECCION = {
  'left': 'a la izquierda',
  'right': 'a la derecha',
  'slight left': 'ligeramente a la izquierda',
  'slight right': 'ligeramente a la derecha',
  'sharp left': 'cerrado a la izquierda',
  'sharp right': 'cerrado a la derecha',
  'straight': 'recto',
  'uturn': 'en U'
};

function instruccion(paso) {
  const m = paso.maneuver || {};
  const dir = DIRECCION[m.modifier] || '';
  const via = paso.name ? ` por ${paso.name}` : '';

  switch (m.type) {
    case 'depart':   return `Comienza${via}`;
    case 'arrive':   return 'Has llegado a tu destino';
    case 'turn':
      if (m.modifier === 'uturn') return `Da la vuelta en U${via}`;
      if (m.modifier === 'straight') return `Sigue recto${via}`;
      return `Gira ${dir}${via}`;
    case 'continue': return `Continúa ${!dir || dir === 'recto' ? 'recto' : dir}${via}`;
    case 'new name': return `Continúa${via}`;
    case 'merge':    return `Incorpórate ${dir}${via}`.replace('  ', ' ');
    case 'fork':     return `Toma la bifurcación ${dir}${via}`.replace('  ', ' ');
    case 'end of road': return `Al final de la calle gira ${dir}${via}`;
    case 'roundabout':
    case 'rotary':   return `En la rotonda toma la salida ${m.exit || ''}${via}`.replace('  ', ' ');
    case 'roundabout turn': return `En la rotonda gira ${dir}${via}`;
    case 'on ramp':  return `Toma la incorporación ${dir}${via}`.replace('  ', ' ');
    case 'off ramp': return `Toma la salida ${dir}${via}`.replace('  ', ' ');
    default:         return `Continúa${via}`;
  }
}

function listarPasos(pasos) {
  elPasos.replaceChildren();
  pasos.forEach((p) => {
    const li = document.createElement('li');
    li.append(instruccion(p));
    if (p.maneuver && p.maneuver.type !== 'arrive') {
      const s = document.createElement('span');
      s.className = 'dist';
      s.textContent = ` · ${distanciaTxt(p.distance)}`;
      li.appendChild(s);
    }
    elPasos.appendChild(li);
  });
}

/* ---------- Llegada y recálculo mientras te mueves ---------- */

function revisarDestino() {
  if (!destino || !ultima || !map) return;

  const metros = map.distance(ultima, destino);

  if (metros <= RADIO_LLEGADA) {
    if (!llego) {
      llego = true;
      vibrar([300, 150, 300, 150, 600]); // ¡reto de la práctica!
    }
    elEstado.textContent = '¡Llegaste a tu destino!';
    return;
  }

  // Si estás en movimiento (seguimiento activo), actualiza la ruta de vez en cuando
  if (watchId !== null
      && Date.now() - rutaT > REINTENTO_RUTA_MS
      && (!rutaPos || map.distance(ultima, rutaPos) > REINTENTO_RUTA_M)) {
    calcularRuta(false);
  }
}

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
