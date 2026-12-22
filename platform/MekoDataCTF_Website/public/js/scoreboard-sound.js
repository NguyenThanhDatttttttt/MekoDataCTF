/* Combat audio belongs to the scoreboard renderer and starts on a user gesture. */
(() => {
  'use strict';
  const button = document.querySelector('[data-combat-sound]');
  if (!button) return;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  let context, master;
  let enabled = false, busy = false;
  let lightningBuffer, lightningLoading;
  let gunshotBuffer, gunshotLoading;
  const lightningSounds = new Set();
  const gunshotSounds = new Set();

  function stopLightning() {
    for (const source of lightningSounds) source.stop();
    lightningSounds.clear();
  }

  function stopGunshots() {
    for (const source of gunshotSounds) source.stop();
    gunshotSounds.clear();
  }

  function loadGunshots() {
    if (gunshotBuffer || gunshotLoading) return;
    gunshotLoading = fetch('/arena-ui/assets/audio/combat-single-shot.wav')
      .then(response => {
        if (!response.ok) throw new Error('Audio unavailable');
        return response.arrayBuffer();
      })
      .then(data => context.decodeAudioData(data))
      .then(buffer => { gunshotBuffer = buffer; })
      .catch(() => { /* Allow retry when sound is enabled again. */ })
      .finally(() => { gunshotLoading = null; });
  }

  function playGunshots() {
    if (!enabled || document.hidden || context.state !== 'running' || !gunshotBuffer) return;
    try {
      // One recording per volley; bound overlap when several teams fire together.
      if (gunshotSounds.size >= 4) {
        const oldest = gunshotSounds.values().next().value;
        oldest.stop();
        gunshotSounds.delete(oldest);
      }
      const source = context.createBufferSource();
      source.buffer = gunshotBuffer;
      const gain = context.createGain();
      gain.gain.value = .8;
      source.connect(gain);
      gain.connect(master);
      source.onended = () => {
        gunshotSounds.delete(source);
        source.disconnect();
        gain.disconnect();
      };
      gunshotSounds.add(source);
      source.start(context.currentTime);
    } catch (_) { /* Audio must not interrupt the volley animation. */ }
  }

  function loadLightning() {
    if (lightningBuffer || lightningLoading) return;
    lightningLoading = fetch('/arena-ui/assets/audio/sla-electric-shock.mp3')
      .then(response => {
        if (!response.ok) throw new Error('Audio unavailable');
        return response.arrayBuffer();
      })
      .then(data => context.decodeAudioData(data))
      .then(buffer => { lightningBuffer = buffer; })
      .catch(() => { /* Keep combat audio usable if the clip cannot load. */ })
      .finally(() => { lightningLoading = null; });
  }

  function playLightning(duration) {
    if (!enabled || document.hidden || context.state !== 'running' || !lightningBuffer) return;
    if (!Number.isFinite(duration) || duration <= 0) return;
    try {
      // Simultaneous awards share one clip, avoiding stacked audio for each team.
      stopLightning();
      const now = context.currentTime;
      const source = context.createBufferSource();
      source.buffer = lightningBuffer;
      source.loop = true;
      const envelope = context.createGain();
      envelope.gain.setValueAtTime(0, now);
      envelope.gain.linearRampToValueAtTime(.8, now + Math.min(.03, duration / 4));
      envelope.gain.setValueAtTime(.8, now + Math.max(duration / 2, duration - .15));
      envelope.gain.linearRampToValueAtTime(0, now + duration);
      source.connect(envelope);
      envelope.connect(master);
      source.onended = () => {
        lightningSounds.delete(source);
        source.disconnect();
        envelope.disconnect();
      };
      lightningSounds.add(source);
      source.start(now);
      source.stop(now + duration);
    } catch (_) { /* Audio must not interrupt the lightning animation. */ }
  }

  function updateButton() {
    button.title = enabled ? 'Tắt âm thanh' : 'Bật âm thanh';
    button.setAttribute('aria-pressed', String(enabled));
    button.setAttribute('aria-label', enabled ? 'Tắt âm thanh giao chiến' : 'Bật âm thanh giao chiến');
  }

  function createAudio() {
    context = new AudioContext();
    master = context.createGain();
    master.gain.value = 0;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.ratio.value = 8;
    master.connect(compressor);
    compressor.connect(context.destination);
    context.addEventListener('statechange', () => {
      if (context.state !== 'running') {
        enabled = false;
        master.gain.value = 0;
        stopLightning();
        stopGunshots();
        updateButton();
      }
    });
  }

  if (!AudioContext) {
    button.title = 'Âm thanh không khả dụng';
    button.setAttribute('aria-label', 'Âm thanh không khả dụng');
    button.disabled = true;
    return;
  }

  button.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try {
      if (enabled) {
        enabled = false;
        master.gain.value = 0;
        stopLightning();
        stopGunshots();
      } else {
        if (!context) createAudio();
        await context.resume();
        enabled = context.state === 'running';
        master.gain.value = enabled && !document.hidden ? 1 : 0;
        if (enabled) {
          loadLightning();
          loadGunshots();
        }
      }
    } catch (_) {
      enabled = false;
      if (master) master.gain.value = 0;
      button.title = 'Bấm để thử bật âm thanh lại';
    } finally {
      busy = false;
      updateButton();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (master) master.gain.value = enabled && !document.hidden ? 1 : 0;
    if (document.hidden) {
      stopLightning();
      stopGunshots();
    }
  });

  document.addEventListener('arena-combat-shot', event => {
    if (event.detail?.first) playGunshots();
  });
  document.addEventListener('arena-sla-lightning', event => playLightning(event.detail?.duration));
})();
