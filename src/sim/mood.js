// Which music mood fits the city (queen owns this file; DOM-free).
//   night      0..1 darkness from the scene
//   population city.population
//   growth     population change since the last call (per frame)
export function pickMood({ night = 0, population = 0, growth = 0 } = {}) {
  if (night > 0.5) return 'night';
  if (population > 800 || growth > 60) return 'busy';
  return 'calm';
}
