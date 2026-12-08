// The shell's player side of the game pause (P / remote) and of the scoreboard (flow-A). Moved out of app.js in
// review-fix2 08.12 so it runs in Node tests with a fake player; app.js calls it on every state change.
// - P pauses the clip itself (`byHost`): only P resumes it. A round that drives the player again (phase / step change,
//   new music command, R) clears that, so P never un-pauses a pause the round made (ЗНАЕМ! → answer).
// - The scoreboard pauses a clip and resumes it on the way back (`board`); P pressed meanwhile: the music waits for P.
// - Any other screen (lobby, setup, teams, music check) stops it.
// A clip counts as running while it plays and also while it is still loading or buffering (review-fix2 4): it would
// start by itself under «⏸ Пауза». music.js keeps such a clip paused once it starts (its `paused` flag) and says
// whether there is something to pause (`canPause()`, music-visual 08.12); without it: isPlaying() or status().

const RUNNING = new Set(['playing', 'loading', 'stalled']);

export function createPauseMusic(getMusic, { stopBed = () => {}, onError = () => {} } = {}) {
  let boardPaused = false;
  let pausedByHost = false;
  const m = () => getMusic() || {};
  function status() {
    try { const mu = m(); return typeof mu.status === 'function' ? (mu.status() || {}).state || null : null; } catch { return null; }
  }
  function running() {
    try {
      const mu = m();
      if (typeof mu.canPause === 'function' ? mu.canPause() : typeof mu.isPlaying === 'function' && mu.isPlaying()) return true;
    } catch { /* ignore */ }
    return RUNNING.has(status()); // also a started clip that is buffering ('stalled'): it would go on by itself
  }
  const call = (fn) => { const mu = m(); if (typeof mu[fn] === 'function') mu[fn](); };

  return {
    get byHost() { return pausedByHost; },
    get board() { return boardPaused; },
    // the round drives the player again (a phase / step change, a new music command, R): P must not resume over it
    roundDrives() { pausedByHost = false; },
    // state.paused changed; `screen` = state.screen after the change; `moved` = the same action moved the round
    pauseChange(on, moved, screen) {
      try {
        if (on) {
          pausedByHost = false;
          if (screen === 'round' && running()) { call('pause'); pausedByHost = true; }
          return;
        }
        if (pausedByHost && !moved && screen === 'scores') {
          // P off on the scoreboard: the clip stays paused under the board and comes back with the round screen
          boardPaused = true;
        } else if (pausedByHost && !moved && status() === 'paused' && screen === 'round') {
          call('resume'); // only our own pause, and not when the round just issued its own music command
        }
        pausedByHost = false;
      } catch (e) { onError(e); }
    },
    // state.screen changed from -> to; `paused` = state.paused after the change
    screenChange(from, to, paused) {
      try {
        if (from === 'round' && to === 'scores') {
          boardPaused = running();
          call('pause');
          stopBed(); // background bed (r2 / r5): belt and braces next to its own watchdog
        } else if (from === 'scores' && to === 'round') {
          if (boardPaused && !paused) call('resume'); // P pressed meanwhile: the music waits for P
          else if (boardPaused) pausedByHost = true;  // … and P resumes it
          boardPaused = false;
        } else if (from === 'round' || from === 'scores') {
          boardPaused = false;
          pausedByHost = false;
          call('stop');
          stopBed();
        }
      } catch (e) { onError(e); }
    },
  };
}
