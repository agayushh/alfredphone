// The clock faces, used on Home and on the always-on display.
import { h, pad, WEEKDAYS, MONTHS } from './core.js';

export function timeParts(now, twelve, seconds) {
  let hours = now.getHours();
  const suffix = twelve ? (hours < 12 ? 'am' : 'pm') : '';
  if (twelve) hours = hours % 12 || 12;
  return { hh: twelve ? String(hours) : pad(hours), mm: pad(now.getMinutes()), ss: seconds ? pad(now.getSeconds()) : '', suffix };
}

export const longDate = (now) => `${WEEKDAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;

const SVG = 'http://www.w3.org/2000/svg';
function line(cls, x1, y1, x2, y2) {
  const l = document.createElementNS(SVG, 'line');
  for (const [k, v] of Object.entries({ class: cls, x1, y1, x2, y2 })) l.setAttribute(k, v);
  return l;
}

function analog() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '-100 -100 200 200');
  svg.setAttribute('class', 'dial');
  for (let i = 0; i < 60; i++) {
    const big = i % 5 === 0;
    const tick = line(big ? 'tick big' : 'tick', 0, big ? -96 : -94, 0, big ? -84 : -91);
    tick.setAttribute('transform', `rotate(${i * 6})`);
    svg.append(tick);
  }
  const hour = line('hand hour', 0, 10, 0, -52), minute = line('hand minute', 0, 14, 0, -78), second = line('hand second', 0, 18, 0, -82);
  svg.append(hour, minute, second);
  return { svg, hour, minute, second };
}

/** A clock that redraws only what changed. face: digital | thin | analog | stacked. */
export function createClock() {
  const el = h('div.clock', { role: 'timer', 'aria-live': 'off' });
  let drawn = '', face = '', parts = null;
  return {
    el,
    update(now, { face: want, twelve, seconds }) {
      const t = timeParts(now, twelve, seconds);
      if (want !== face) {
        face = want;
        drawn = '';
        el.className = 'clock face-' + face;
        if (face === 'analog') { parts = analog(); el.replaceChildren(parts.svg); }
        else {
          parts = { hh: h('span.hh'), colon: h('span.colon', ':'), mm: h('span.mm'), ss: h('span.ss'), suffix: h('span.suffix') };
          el.replaceChildren(parts.hh, parts.colon, parts.mm, parts.ss, parts.suffix);
        }
      }
      const key = `${t.hh}:${t.mm}:${t.ss}${t.suffix}`;
      if (key === drawn) return;
      drawn = key;
      el.setAttribute('aria-label', `${t.hh}:${t.mm} ${t.suffix}`.trim());
      if (face === 'analog') {
        const m = now.getMinutes(), s = now.getSeconds();
        parts.hour.setAttribute('transform', `rotate(${(now.getHours() % 12) * 30 + m / 2})`);
        parts.minute.setAttribute('transform', `rotate(${m * 6 + (seconds ? s / 10 : 0)})`);
        parts.second.setAttribute('transform', `rotate(${s * 6})`);
        parts.second.style.display = seconds ? '' : 'none';
      } else {
        parts.hh.textContent = t.hh;
        parts.mm.textContent = t.mm;
        parts.ss.textContent = t.ss;
        parts.ss.hidden = !t.ss;
        parts.suffix.textContent = t.suffix;
        parts.suffix.hidden = !t.suffix;
      }
    },
  };
}
