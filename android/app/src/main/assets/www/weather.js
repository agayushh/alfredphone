// Open-Meteo, for the place set on the computer or, with the app's local weather on, the phone's rough place.
import { API, PANEL_HEADERS, native, store } from './core.js';
import { S, emit } from './state.js';

const WORDS = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle',
  53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers',
  81: 'Showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail',
  99: 'Thunderstorm, hail' };

function place() {
  try {
    const p = JSON.parse(native('weatherLocation', '') || 'null');
    if (Number.isFinite(p?.lat) && Number.isFinite(p?.lon)) return { ...p, phone: true };
  } catch (_) {}
  return S.config?.weather || null;
}

let busy = false;
export async function loadWeather(force = false) {
  const p = place();
  if (!p || busy) return;
  const unit = S.config?.weather?.unit === 'fahrenheit' ? 'fahrenheit' : 'celsius';
  const key = `${p.lat},${p.lon},${unit}`;
  if (!force && S.weather?.key === key && Date.now() - S.weather.at < 14 * 60_000) return;
  busy = true;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&temperature_unit=${unit}`
      + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max'
      + '&timezone=auto&forecast_days=1';
    let r;
    try { r = await fetch(url, { signal: AbortSignal.timeout(8000) }); }
    catch (e) {
      if (p.phone) throw e; // the phone's place never goes through the computer
      r = await fetch(`${API}/proxy?url=${encodeURIComponent(url)}`, { headers: PANEL_HEADERS, signal: AbortSignal.timeout(8000) });
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    if (!d?.current) throw new Error('no forecast');
    S.weather = {
      key, at: Date.now(), city: p.city || '',
      temp: Math.round(d.current.temperature_2m), text: WORDS[d.current.weather_code] || '',
      high: Math.round(d.daily?.temperature_2m_max?.[0]), low: Math.round(d.daily?.temperature_2m_min?.[0]),
      rain: d.daily?.precipitation_probability_max?.[0] ?? null,
    };
    store.set('weather', S.weather);
    emit('weather');
  } catch (_) {
    // the last reading stays; it is shown only while it is recent
  } finally { busy = false; }
}

export const freshWeather = () => (S.weather && Date.now() - S.weather.at < 3 * 3600_000 ? S.weather : null);
