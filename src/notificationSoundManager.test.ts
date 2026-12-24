import assert from "node:assert/strict";
import test from "node:test";
import { NotificationSoundManager, startNotificationAudioFromGesture } from "./notificationSoundManager.ts";
import type { NotificationAudio } from "./notificationSoundManager.ts";

class FakeAudio implements NotificationAudio {
  loop = false;
  muted = false;
  volume = 1;
  currentTime = 0;
  playCalls = 0;
  pauseCalls = 0;
  private listeners = new Map<string, Set<EventListener>>();
  playImplementation: () => Promise<void> = () => Promise.resolve();

  async play() {
    this.playCalls += 1;
    return this.playImplementation();
  }

  pause() {
    this.pauseCalls += 1;
  }

  addEventListener(type: string, listener: EventListener) {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListener) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string) {
    this.listeners.get(type)?.forEach((listener) => listener(new Event(type)));
  }
}

function fakeScheduler() {
  const timers: Array<{ callback: () => void; delayMs: number; cancelled: boolean }> = [];
  return {
    timers,
    schedule(callback: () => void, delayMs: number) {
      const timer = { callback, delayMs, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    },
  };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

test("notification audio is primed synchronously during the enabling gesture", () => {
  const audio = new FakeAudio();
  let resolvePlayback: (() => void) | undefined;
  audio.playImplementation = () => new Promise<void>((resolve) => { resolvePlayback = resolve; });

  const playback = startNotificationAudioFromGesture(audio);

  assert.equal(audio.playCalls, 1);
  assert.equal(audio.muted, true);
  resolvePlayback?.();
  return playback;
});

test("plays notifications serially and stops each at the ten-second limit", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);

  manager.playOnce("notification-1", 0.6);
  manager.playOnce("notification-2", 0.7);
  await flushPromises();

  assert.equal(audio.playCalls, 1);
  assert.equal(audio.loop, false);
  assert.equal(scheduler.timers[0].delayMs, 10_000);
  assert.equal(audio.volume, 0.6);

  scheduler.timers[0].callback();
  await flushPromises();
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.playCalls, 2);
  assert.equal(scheduler.timers[1].delayMs, 10_000);
  assert.equal(audio.volume, 0.7);

  scheduler.timers[1].callback();
  assert.equal(audio.pauseCalls, 2);
  assert.equal(audio.currentTime, 0);
  manager.destroy();
});

test("customer assistance alerts repeat until explicitly stopped", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);

  manager.playOnce("handoff-notification", 0.6, true);
  await flushPromises();

  assert.equal(audio.loop, true);
  assert.equal(audio.playCalls, 1);
  assert.equal(scheduler.timers.length, 0);

  manager.stop();
  assert.equal(audio.loop, false);
  assert.equal(audio.pauseCalls, 1);
  manager.destroy();
});

test("repeating alerts stay active until every notification is acknowledged", async () => {
  const audio = new FakeAudio();
  const manager = new NotificationSoundManager(audio);
  manager.setReady(true);

  manager.playOnce("handoff-one", 0.6, true);
  manager.playOnce("handoff-two", 0.7, true);
  await flushPromises();
  assert.equal(audio.loop, true);

  manager.stop("handoff-one");
  await flushPromises();
  assert.equal(audio.loop, true);
  assert.equal(audio.playCalls, 2);

  manager.stop("handoff-two");
  assert.equal(audio.loop, false);
  assert.equal(audio.currentTime, 0);
  manager.destroy();
});

test("manual stop cancels the timer and prevents duplicate and queued replay", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);
  manager.playOnce("notification-1", 0.5);
  manager.playOnce("notification-2", 0.5);
  await flushPromises();

  manager.stop();
  scheduler.timers[0].callback();
  manager.playOnce("notification-1", 0.5);
  manager.setReady(true);
  await flushPromises();

  assert.equal(scheduler.timers[0].cancelled, true);
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.currentTime, 0);
  manager.destroy();
});

test("a stopped pending play request cannot restart audio when its promise resolves", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  let resolvePlay: (() => void) | undefined;
  audio.playImplementation = () => new Promise<void>((resolve) => { resolvePlay = resolve; });
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);
  manager.playOnce("notification-1", 0.5);

  manager.stop();
  manager.playOnce("notification-1", 0.5);
  manager.playOnce("notification-2", 0.5);
  resolvePlay?.();
  await flushPromises();

  assert.equal(audio.playCalls, 2);
  assert.equal(audio.currentTime, 0);
  assert.equal(scheduler.timers[0].cancelled, true);
  manager.destroy();
});

test("a new notification can start immediately after stopping an unresolved play request", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  let resolveFirstPlay: (() => void) | undefined;
  audio.playImplementation = () => audio.playCalls === 1
    ? new Promise<void>((resolve) => { resolveFirstPlay = resolve; })
    : Promise.resolve();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);

  manager.playOnce("notification-1", 0.5);
  manager.stop();
  manager.playOnce("notification-2", 0.5);
  await flushPromises();

  assert.equal(audio.playCalls, 2);
  assert.equal(scheduler.timers[0].cancelled, true);
  assert.equal(scheduler.timers[1].delayMs, 10_000);

  const pauseCalls = audio.pauseCalls;
  resolveFirstPlay?.();
  await flushPromises();
  assert.equal(audio.pauseCalls, pauseCalls);

  manager.destroy();
});

test("a stale rejected play request does not stop a newer notification", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  let rejectFirstPlay: ((error: unknown) => void) | undefined;
  audio.playImplementation = () => audio.playCalls === 1
    ? new Promise<void>((_resolve, reject) => { rejectFirstPlay = reject; })
    : Promise.resolve();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);

  manager.playOnce("notification-1", 0.5);
  manager.stop();
  manager.playOnce("notification-2", 0.5);
  await flushPromises();
  const pauseCalls = audio.pauseCalls;

  rejectFirstPlay?.(new DOMException("Playback was cancelled.", "AbortError"));
  await flushPromises();

  assert.equal(audio.playCalls, 2);
  assert.equal(audio.pauseCalls, pauseCalls);
  assert.equal(scheduler.timers[1].cancelled, false);
  manager.destroy();
});

test("sound disable and natural audio end stop playback without replaying an ID", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);
  manager.playOnce("notification-1", 0.5);
  await flushPromises();

  audio.emit("ended");
  assert.equal(audio.currentTime, 0);
  manager.setEnabled(false);
  manager.setEnabled(true);
  manager.playOnce("notification-1", 0.5);
  await flushPromises();

  assert.equal(audio.playCalls, 1);
  manager.destroy();
});

test("notifications wait while hidden and resume once when the tab becomes visible", async () => {
  const audio = new FakeAudio();
  const scheduler = fakeScheduler();
  const manager = new NotificationSoundManager(audio, { schedule: scheduler.schedule });
  manager.setReady(true);
  manager.setVisible(false);
  manager.playOnce("notification-hidden", 0.5);

  assert.equal(audio.playCalls, 0);
  manager.setVisible(true);
  await flushPromises();
  assert.equal(audio.playCalls, 1);
  assert.equal(scheduler.timers.length, 1);

  manager.setVisible(false);
  assert.equal(audio.currentTime, 0);
  assert.equal(scheduler.timers[0].cancelled, true);
  manager.setVisible(true);
  await flushPromises();
  assert.equal(audio.playCalls, 2);
  manager.destroy();
});

test("unsupported audio switches to the fallback once and still deduplicates notification IDs", async () => {
  const audio = new FakeAudio();
  let fallbackCalls = 0;
  let fallbackEnds: Array<() => void> = [];
  let errors = 0;
  const manager = new NotificationSoundManager(audio, {
    fallbackPlayer: (_volume, _repeat, onEnded) => {
      fallbackCalls += 1;
      fallbackEnds.push(onEnded);
      return () => undefined;
    },
    onError: () => { errors += 1; },
  });
  audio.playImplementation = () => Promise.reject(new Error("Unsupported audio source."));
  manager.setReady(true);

  manager.playOnce("notification-1", 0.6);
  await flushPromises();
  manager.playOnce("notification-1", 0.6);
  manager.playOnce("notification-2", 0.7);

  assert.equal(audio.playCalls, 1);
  assert.equal(fallbackCalls, 1);
  assert.equal(errors, 0);
  fallbackEnds[0]();
  await flushPromises();
  assert.equal(fallbackCalls, 2);
  fallbackEnds[1]();
  manager.destroy();
});

test("repeating fallback alerts stop when their notification is acknowledged", async () => {
  const audio = new FakeAudio();
  let fallbackCalls = 0;
  let cancelCalls = 0;
  const manager = new NotificationSoundManager(audio, {
    fallbackPlayer: () => {
      fallbackCalls += 1;
      return () => { cancelCalls += 1; };
    },
  });
  manager.setFallbackEnabled(true);
  manager.setReady(true);

  manager.playOnce("handoff-notification", 0.6, true);
  manager.stop("handoff-notification");

  assert.equal(audio.playCalls, 0);
  assert.equal(fallbackCalls, 1);
  assert.equal(cancelCalls, 1);
  manager.destroy();
});

test("browser-generated notification sound works without loading a media asset", async () => {
  const scheduler = fakeScheduler();
  const played: Array<{ volume: number; repeat: boolean }> = [];
  let finishPlayback: (() => void) | undefined;
  const manager = new NotificationSoundManager(null, {
    schedule: scheduler.schedule,
    fallbackPlayer: (volume, repeat, onEnded) => {
      played.push({ volume, repeat });
      finishPlayback = onEnded;
      return () => undefined;
    },
  });
  manager.setFallbackEnabled(true);
  manager.setReady(true);

  manager.playOnce("callback-request-1", 0.6);
  await flushPromises();
  manager.playOnce("callback-request-1", 0.6);

  assert.deepEqual(played, [{ volume: 0.6, repeat: false }]);
  assert.equal(scheduler.timers[0].delayMs, 10_000);
  finishPlayback?.();
  manager.destroy();
});
