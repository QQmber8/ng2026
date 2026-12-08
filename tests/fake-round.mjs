// Tiny round module implementing the CONTRACT round interface, for core tests.
// Not a real round. createFakeRound() returns a fresh module with its own counters.

export function createFakeRound(id = 'r2') {
  const calls = { init: 0, reduce: 0 };
  const mod = {
    id,
    title: 'Fake round',
    usesPhones: true,
    calls,
    init(content) {
      calls.init++;
      return { phase: 'question', qi: 0, correct: content ? content.correct : 1, answers: {} };
    },
    reduce(rs, action, ctx) {
      calls.reduce++;
      switch (action.type) {
        case `${id}/next`: {
          if (rs.phase === 'question') {
            const score = Object.entries(rs.answers)
              .filter(([, a]) => a.value === rs.correct)
              .map(([team]) => ({ team, pts: 2, note: `q${rs.qi}` }));
            return { rs: { ...rs, phase: 'reveal' }, score };
          }
          return { rs: { ...rs, phase: 'question', qi: rs.qi + 1, answers: {} }, score: [] };
        }
        case `${id}/phone`: {
          if (rs.phase !== 'question' || rs.answers[action.team]) return { rs, score: [] }; // first answer only
          const value = action.payload ? action.payload.value : null;
          return { rs: { ...rs, answers: { ...rs.answers, [action.team]: { value, at: action.at } } }, score: [] };
        }
        case `${id}/tick`:
          return { rs: { ...rs }, score: [] }; // new object, same content
        case `${id}/mutate`:
          rs.phase = 'mutated'; // buggy round: mutates its input
          return { rs, score: [] };
        case `${id}/boom`:
          throw new Error('boom');
        case `${id}/give`:
          return { rs, score: [{ team: action.team, pts: action.pts, note: 'give' }] };
        default:
          return { rs, score: [] };
      }
    },
    publicPhone(rs, ctx) {
      if (rs.phase !== 'question') return { view: 'wait', text: 'ждём' };
      return { view: 'choice', qid: `q${rs.qi}`, n: 4, msLeft: 15000, mine: null };
    },
    publicHost(rs, ctx) {
      return { phase: rs.phase, qi: rs.qi, teams: ctx.teams.length };
    },
    answered(rs) {
      return Object.keys(rs.answers);
    },
    render() {},
    keys: { ' ': `${id}/next` },
    done(rs) {
      return rs.qi >= 2;
    },
  };
  return mod;
}
