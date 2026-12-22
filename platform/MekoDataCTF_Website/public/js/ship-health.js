/* Presentation only: continuous health based on distinct flags lost in each round. */
(() => {
  'use strict';
  const ROUND_CAPACITY = { 1: 50, 2: 30 };
  const capacity = round => ROUND_CAPACITY[Number(round)] || ROUND_CAPACITY[1];

  window.createShipHealth = () => {
    return (game, roundLosses) => {
      const round = Number(game.round) || 1, max = capacity(round);
      const health = {};
      for (const row of roundLosses) {
        if (Number(row.round) !== round || row.team_id == null) continue;
        const lost = Number(row.flags_lost);
        if (!Number.isFinite(lost) || lost < 0) continue;
        health[String(row.team_id)] = { remaining: Math.max(0, max - Math.floor(lost)), max };
      }
      return health;
    };
  };

  window.updateShipHealth = (plate, health, round = 1) => {
    if (!plate) return;
    const max = capacity(round);
    const remaining = Number(health?.remaining ?? max);
    const value = Number.isFinite(remaining) ? Math.max(0, Math.min(max, Math.floor(remaining))) : max;
    const ratio = value / max;
    let bar = plate.querySelector('.ship-health');
    if (!bar) {
      bar = document.createElement('span');
      bar.className = 'ship-health';
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-label', 'Thanh máu theo số flag còn lại trong round');
      const emitter = document.createElement('span');
      emitter.className = 'ship-health-emitter';
      emitter.setAttribute('aria-hidden', 'true');
      emitter.innerHTML = `<svg viewBox="0 0 32 32" focusable="false">
        <path fill="#071522" stroke="currentColor" stroke-width="1.2" d="m9 3 14 0 7 13-7 13H9L2 16Z"/>
        <path fill="none" stroke="currentColor" stroke-opacity=".45" d="m10.5 6 11 0 5.5 10-5.5 10h-11L5 16Z"/>
        <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" d="M13 10h6l3 6-3 6h-6l-3-6Z"/>
        <path fill="currentColor" d="m17 9-6 8h4l-1 6 7-9h-5Z"/>
        <path stroke="#e8fbff" stroke-width="1.5" d="M11 3h9M24 27l3-5"/>
      </svg>`;
      const frame = document.createElement('span');
      frame.className = 'ship-health-frame';
      frame.setAttribute('aria-hidden', 'true');
      frame.innerHTML = '<span class="ship-health-track"><i class="ship-health-fill"><span class="ship-health-flow"></span><span class="ship-health-flow"></span></i></span>';
      bar.append(emitter, frame);
      plate.appendChild(bar);
    }
    if (bar.dataset.value === String(value) && bar.dataset.max === String(max)) return;
    bar.dataset.value = String(value);
    bar.dataset.max = String(max);
    bar.dataset.level = ratio < .2 ? 'red' : ratio <= .6 ? 'yellow' : 'green';
    bar.setAttribute('aria-valuemax', String(max));
    bar.setAttribute('aria-valuenow', String(value));
    bar.title = `Round ${round} · Máu ${value}/${max}`;
    bar.querySelector('.ship-health-fill').style.width = `${ratio * 100}%`;
  };
})();
