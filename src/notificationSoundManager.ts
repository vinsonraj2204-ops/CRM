export type NotificationAudio = Pick<
  HTMLAudioElement,
  "loop" | "muted" | "volume" | "currentTime" | "play" | "pause" | "addEventListener" | "removeEventListener"
>;

export type NotificationFallbackPlayer = (
  volume: number,
  repeat: boolean,
  onEnded: () => void,
) => () => void;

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
  private readonly audio: NotificationAudio | null;
  private readonly maxPlaybackMs: number;
  private readonly schedule: ScheduleTimeout;
  private readonly onError: (error: unknown) => void;
  private readonly fallbackPlayer: NotificationFallbackPlayer | null;
  private readonly onFallback: (error: unknown) => void;
  private readonly playedIds = new Set<string>();
  private readonly queue: SoundRequest[] = [];
  private readonly repeatingRequests = new Map<string, number>();
  private cancelPlaybackTimeout: (() => void) | null = null;
  private cancelFallbackPlayback: (() => void) | null = null;
  private currentRequest: SoundRequest | null = null;
  private generation = 0;
  private ready = false;
  private enabled = true;
  private visible = true;
  private fallbackEnabled = false;
  private playing = false;
  private playRequestPending = false;

  private readonly handleEnded = () => {
    if (this.playing && !this.fallbackEnabled) this.finishPlayback(this.generation, true);
  };

  private readonly handleAudioError = () => {
    if (this.playing && !this.fallbackEnabled) {
      this.failPlayback(this.generation, new Error("The notification sound could not be played."));
    }
  };

  constructor(
    audio: NotificationAudio | null,
    {
      maxPlaybackMs = 10_000,
      schedule = scheduleTimeout,
      onError = () => undefined,
      fallbackPlayer = null,
      onFallback = () => undefined,
    }: {
      maxPlaybackMs?: number;
      schedule?: ScheduleTimeout;
      onError?: (error: unknown) => void;
      fallbackPlayer?: NotificationFallbackPlayer | null;
      onFallback?: (error: unknown) => void;
    } = {},
  ) {
    this.audio = audio;
    this.maxPlaybackMs = maxPlaybackMs;
    this.schedule = schedule;
    this.onError = onError;
    this.fallbackPlayer = fallbackPlayer;
    this.onFallback = onFallback;
    if (this.audio) {
      this.audio.loop = false;
      this.audio.addEventListener("ended", this.handleEnded);
      this.audio.addEventListener("error", this.handleAudioError);
    }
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
      if (this.audio) {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.audio.loop = false;
      }
      this.cancelFallbackPlayback?.();
      this.cancelFallbackPlayback = null;
    } else if (visible) {
      this.startNext();
    }
  }

  setFallbackEnabled(enabled: boolean) {
    if (this.fallbackEnabled === enabled) return;
    const request = this.currentRequest;
    if (this.playing || this.playRequestPending) this.resetCurrentPlayback();
    this.fallbackEnabled = enabled;
    if (request && this.ready && this.enabled && this.visible) {
      if (enabled) this.startFallbackPlayback(request);
      else {
        this.currentRequest = request;
        this.startNext();
      }
    } else {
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
    this.cancelFallbackPlayback?.();
    this.cancelFallbackPlayback = null;
    this.playing = false;
    this.playRequestPending = false;
    this.currentRequest = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.currentTime = 0;
      this.audio.loop = false;
    }
  }

  destroy() {
    this.stop();
    this.ready = false;
    if (this.audio) {
      this.audio.removeEventListener("ended", this.handleEnded);
      this.audio.removeEventListener("error", this.handleAudioError);
    }
  }

  private startNext() {
    if (!this.ready || !this.enabled || !this.visible || this.playing || this.playRequestPending) return;
    const repeatingRequest = this.repeatingRequests.entries().next().value;
    const request = this.currentRequest || (repeatingRequest
      ? { id: repeatingRequest[0], volume: repeatingRequest[1], repeat: true }
      : this.queue.shift());
    if (!request) return;

    this.currentRequest = request;
    if (this.fallbackEnabled) {
      this.startFallbackPlayback(request);
      return;
    }
    if (!this.audio) {
      this.failPlayback(this.generation, new Error("The notification audio source is unavailable."));
      return;
    }
    const audio = this.audio;
    this.generation += 1;
    const generation = this.generation;
    this.playing = true;
    this.playRequestPending = true;
    audio.loop = request.repeat;
    audio.muted = false;
    audio.volume = request.volume;
    audio.currentTime = 0;
    if (!request.repeat) {
      this.cancelPlaybackTimeout = this.schedule(() => {
        this.finishPlayback(generation, true);
      }, this.maxPlaybackMs);
    }

    try {
      void audio.play().then(
        () => this.handlePlayResolved(generation),
        (error: unknown) => this.handlePlayRejected(generation, error),
      );
    } catch (error) {
      this.handlePlayRejected(generation, error);
    }
  }

  private startFallbackPlayback(request: SoundRequest) {
    if (!this.fallbackPlayer) {
      this.failPlayback(this.generation, new Error("The browser audio fallback is unavailable."));
      return;
    }

    this.generation += 1;
    const generation = this.generation;
    this.currentRequest = request;
    this.playing = true;
    this.playRequestPending = false;
    if (!request.repeat) {
      this.cancelPlaybackTimeout = this.schedule(() => {
        this.finishPlayback(generation, true);
      }, this.maxPlaybackMs);
    }

    try {
      this.cancelFallbackPlayback = this.fallbackPlayer(
        request.volume,
        request.repeat,
        () => this.finishPlayback(generation, true),
      );
    } catch (error) {
      this.failPlayback(generation, error);
    }
  }

  private handlePlayResolved(generation: number) {
    if (generation !== this.generation) {
      if (!this.playing && !this.playRequestPending) {
        this.audio?.pause();
        if (this.audio) this.audio.currentTime = 0;
        this.startNext();
      }
      return;
    }
    this.playRequestPending = false;
  }

  private handlePlayRejected(generation: number, error: unknown) {
    if (generation !== this.generation) {
      if (!this.playing && !this.playRequestPending) {
        this.audio?.pause();
        if (this.audio) this.audio.currentTime = 0;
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
    this.cancelFallbackPlayback?.();
    this.cancelFallbackPlayback = null;
    this.playing = false;
    this.currentRequest = null;
    this.audio?.pause();
    if (this.audio) this.audio.currentTime = 0;
    if (playNext) this.startNext();
  }

  private failPlayback(generation: number, error: unknown) {
    if (generation !== this.generation) return;
    const failedRequest = this.currentRequest;
    if (!this.fallbackEnabled && this.fallbackPlayer && failedRequest) {
      this.cancelPlaybackTimeout?.();
      this.cancelPlaybackTimeout = null;
      this.playing = false;
      this.playRequestPending = false;
      this.currentRequest = null;
      this.audio?.pause();
      if (this.audio) this.audio.currentTime = 0;
      this.fallbackEnabled = true;
      this.onFallback(error);
      this.startFallbackPlayback(failedRequest);
      return;
    }
    this.generation += 1;
    this.cancelPlaybackTimeout?.();
    this.cancelPlaybackTimeout = null;
    this.cancelFallbackPlayback?.();
    this.cancelFallbackPlayback = null;
    this.playing = false;
    this.ready = false;
    this.queue.length = 0;
    this.repeatingRequests.clear();
    this.currentRequest = null;
    this.audio?.pause();
    if (this.audio) this.audio.currentTime = 0;
    this.onError(error);
  }
}
