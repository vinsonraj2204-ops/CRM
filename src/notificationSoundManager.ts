export type NotificationAudio = Pick<
  HTMLAudioElement,
  "loop" | "muted" | "volume" | "currentTime" | "play" | "pause" | "addEventListener" | "removeEventListener"
>;

export function startNotificationAudioFromGesture(audio: Pick<NotificationAudio, "muted" | "play">) {
  audio.muted = true;
  return audio.play();
}

type SoundRequest = {
  id: string;
  volume: number;
  repeat: boolean;
};

type ScheduleTimeout = (callback: () => void, delayMs: number) => () => void;

const scheduleTimeout: ScheduleTimeout = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

export class NotificationSoundManager {
  private readonly audio: NotificationAudio;
  private readonly maxPlaybackMs: number;
  private readonly schedule: ScheduleTimeout;
  private readonly onError: (error: unknown) => void;
  private readonly playedIds = new Set<string>();
  private readonly queue: SoundRequest[] = [];
  private readonly repeatingRequests = new Map<string, number>();
  private cancelPlaybackTimeout: (() => void) | null = null;
  private currentRequest: SoundRequest | null = null;
  private generation = 0;
  private ready = false;
  private enabled = true;
  private visible = true;
  private playing = false;
  private playRequestPending = false;

  private readonly handleEnded = () => {
    if (this.playing) this.finishPlayback(this.generation, true);
  };

  private readonly handleAudioError = () => {
    if (this.playing) this.failPlayback(this.generation, new Error("The notification sound could not be played."));
  };

  constructor(
    audio: NotificationAudio,
    {
      maxPlaybackMs = 10_000,
      schedule = scheduleTimeout,
      onError = () => undefined,
    }: {
      maxPlaybackMs?: number;
      schedule?: ScheduleTimeout;
      onError?: (error: unknown) => void;
    } = {},
  ) {
    this.audio = audio;
    this.maxPlaybackMs = maxPlaybackMs;
    this.schedule = schedule;
    this.onError = onError;
    this.audio.loop = false;
    this.audio.addEventListener("ended", this.handleEnded);
    this.audio.addEventListener("error", this.handleAudioError);
  }

  setReady(ready: boolean) {
    this.ready = ready;
    if (ready) {
      this.startNext();
    } else if (this.playing) {
      this.stop();
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (enabled) {
      this.startNext();
    } else {
      this.stop();
    }
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    if (!visible && (this.playing || this.playRequestPending)) {
      this.generation += 1;
      this.cancelPlaybackTimeout?.();
      this.cancelPlaybackTimeout = null;
      this.playing = false;
      this.playRequestPending = false;
      this.audio.pause();
      this.audio.currentTime = 0;
      this.audio.loop = false;
    } else if (visible) {
      this.startNext();
    }
  }

  playOnce(id: string, volume: number, repeat = false) {
    if (!id || this.playedIds.has(id)) return;
    this.playedIds.add(id);
    if (!this.enabled) return;
    const safeVolume = Math.max(0, Math.min(1, volume));
    if (repeat) this.repeatingRequests.set(id, safeVolume);
    else this.queue.push({ id, volume: safeVolume, repeat: false });
    if (repeat && this.playing && !this.currentRequest?.repeat) {
      this.resetCurrentPlayback();
    }
    this.startNext();
  }

  stop(id?: string) {
    if (id) {
      this.repeatingRequests.delete(id);
      for (let index = this.queue.length - 1; index >= 0; index -= 1) {
        if (this.queue[index].id === id) this.queue.splice(index, 1);
      }
      if (this.currentRequest?.id === id) {
        this.resetCurrentPlayback();
        this.startNext();
      }
      return;
    }
    this.repeatingRequests.clear();
    this.queue.length = 0;
    this.resetCurrentPlayback();
  }

  private resetCurrentPlayback() {
    this.generation += 1;
    this.cancelPlaybackTimeout?.();
    this.cancelPlaybackTimeout = null;
    this.playing = false;
    this.playRequestPending = false;
    this.currentRequest = null;
    this.audio.pause();
    this.audio.currentTime = 0;
    this.audio.loop = false;
  }

  destroy() {
    this.stop();
    this.ready = false;
    this.audio.removeEventListener("ended", this.handleEnded);
    this.audio.removeEventListener("error", this.handleAudioError);
  }

  private startNext() {
    if (!this.ready || !this.enabled || !this.visible || this.playing || this.playRequestPending) return;
    const repeatingRequest = this.repeatingRequests.entries().next().value;
    const request = this.currentRequest || (repeatingRequest
      ? { id: repeatingRequest[0], volume: repeatingRequest[1], repeat: true }
      : this.queue.shift());
    if (!request) return;

    this.generation += 1;
    const generation = this.generation;
    this.currentRequest = request;
    this.playing = true;
    this.playRequestPending = true;
    this.audio.loop = request.repeat;
    this.audio.muted = false;
    this.audio.volume = request.volume;
    this.audio.currentTime = 0;
    if (!request.repeat) {
      this.cancelPlaybackTimeout = this.schedule(() => {
        this.finishPlayback(generation, true);
      }, this.maxPlaybackMs);
    }

    try {
      void this.audio.play().then(
        () => this.handlePlayResolved(generation),
        (error: unknown) => this.handlePlayRejected(generation, error),
      );
    } catch (error) {
      this.handlePlayRejected(generation, error);
    }
  }

  private handlePlayResolved(generation: number) {
    if (generation !== this.generation) {
      if (!this.playing && !this.playRequestPending) {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.startNext();
      }
      return;
    }
    this.playRequestPending = false;
  }

  private handlePlayRejected(generation: number, error: unknown) {
    if (generation !== this.generation) {
      if (!this.playing && !this.playRequestPending) {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.startNext();
      }
      return;
    }
    this.playRequestPending = false;
    this.failPlayback(generation, error);
  }

  private finishPlayback(generation: number, playNext: boolean) {
    if (generation !== this.generation || !this.playing) return;
    this.generation += 1;
    this.cancelPlaybackTimeout?.();
    this.cancelPlaybackTimeout = null;
    this.playing = false;
    this.currentRequest = null;
    this.audio.pause();
    this.audio.currentTime = 0;
    if (playNext) this.startNext();
  }

  private failPlayback(generation: number, error: unknown) {
    if (generation !== this.generation) return;
    this.generation += 1;
    this.cancelPlaybackTimeout?.();
    this.cancelPlaybackTimeout = null;
    this.playing = false;
    this.ready = false;
    this.queue.length = 0;
    this.repeatingRequests.clear();
    this.currentRequest = null;
    this.audio.pause();
    this.audio.currentTime = 0;
    this.onError(error);
  }
}
