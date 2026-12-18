// Blossom, the showman (style `beauty`). The plan: a list of goals in the order
// she tries them; a goal returns the change it made, or null when it can do
// nothing now (docs/managers-sim.md, "Adding a manager").
import { say } from './managers-kit.js';

function waiting(ctx) {
  return { kind: 'wait', text: `${ctx.who}: still drawing up plans.` };
}

export const beautyGoals = [waiting];
