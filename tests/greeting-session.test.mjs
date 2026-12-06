import assert from "node:assert/strict";
import test from "node:test";
import { OpeningGreetingSession } from "../dist/greeting-session.js";

function setup() {
  let count = 0, idle = true, stops = 0;
  const spoken = [];
  const session = new OpeningGreetingSession({
    next: () => ({ text: `问候 ${count + 1}` }), token: () => String(++count),
    canOffer: () => idle,
    speak: (text, token) => { session.invalidate(); spoken.push({ text, token }); },
    stopSpeech: () => { stops++; session.invalidate(); },
  });
  return { session, spoken, busy: () => { idle = false; }, idle: () => { idle = true; }, stops: () => stops };
}

test("opening accepts once and speaks the exact offered text despite synchronous invalidation", () => {
  const app = setup(), offer = app.session.offer();
  assert.ok(app.session.accept(offer.token));
  assert.deepEqual(app.spoken, [offer]);
  assert.equal(app.session.accept(offer.token), false);
  app.session.cancel(offer.token);
  assert.equal(app.stops(), 1);
  app.session.cancel(offer.token);
  assert.equal(app.stops(), 1);
});

test("replaced, cancelled and malformed acknowledgements cannot start speech", () => {
  const app = setup(), old = app.session.offer(), current = app.session.offer();
  assert.equal(app.session.accept(old.token), false);
  app.session.cancel(old.token);
  assert.equal(app.session.accept({ token: current.token }), false);
  assert.equal(app.session.accept(current.token), true);
  assert.equal(app.spoken.length, 1);
});

test("a conversation started after an offer prevents accepting it", () => {
  const app = setup(), offer = app.session.offer();
  app.busy();
  assert.equal(app.session.accept(offer.token), false);
  app.idle();
  assert.equal(app.session.accept(offer.token), false);
  assert.deepEqual(app.spoken, []);
});

test("a duplicate busy offer preserves ownership needed to cancel the active greeting", () => {
  const app = setup(), offer = app.session.offer();
  app.session.accept(offer.token);
  app.busy();
  assert.equal(app.session.offer(), null);
  app.session.cancel();
  assert.equal(app.stops(), 1);
});

test("normal speech invalidation makes late greeting cancels harmless", () => {
  const app = setup(), offer = app.session.offer();
  app.session.accept(offer.token);
  app.session.invalidate();
  app.session.cancel(offer.token);
  app.session.cancel();
  assert.equal(app.stops(), 0);
});

test("a stale cancel cannot stop a newer greeting", () => {
  const app = setup(), old = app.session.offer();
  app.session.accept(old.token);
  const current = app.session.offer();
  app.session.accept(current.token);
  app.session.cancel(old.token);
  assert.equal(app.stops(), 0);
  app.session.cancel(current.token);
  assert.equal(app.stops(), 1);
});

test("hiding cancels both pending and active ownership without recursive stopping", () => {
  const app = setup(), offer = app.session.offer();
  app.session.accept(offer.token);
  const pending = app.session.offer();
  app.session.cancel();
  assert.equal(app.session.accept(pending.token), false);
  assert.equal(app.stops(), 1);
});
