import { describe, it, expect, vi } from "vitest";
import {
  createSpeechController,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  type BrowserSpeechRecognition,
  type SpeechRecognitionErrorEventLike,
  type SpeechRecognitionResultEventLike,
} from "../speech";

/** Fake that, like a strict browser, throws when stop/abort is called twice. */
class FakeRecognition implements BrowserSpeechRecognition {
  static instances: FakeRecognition[] = [];

  lang = "";
  interimResults = false;
  continuous = true;
  maxAlternatives = 0;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
  onend: (() => void) | null = null;

  private ended = false;

  start = vi.fn();
  stop = vi.fn(() => this.finish());
  abort = vi.fn(() => this.finish());

  constructor() {
    FakeRecognition.instances.push(this);
  }

  private finish() {
    if (this.ended) throw new Error("InvalidStateError");
    this.ended = true;
  }
}

class OtherRecognition extends FakeRecognition {}

function setup(lang?: string) {
  FakeRecognition.instances = [];
  const callbacks = { onTranscript: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
  const controller = createSpeechController(callbacks, {
    lang,
    win: { SpeechRecognition: FakeRecognition },
  });
  controller.start();
  const recognition = FakeRecognition.instances.at(-1)!;
  return { callbacks, controller, recognition };
}

describe("getSpeechRecognitionConstructor", () => {
  it("prefers the standard constructor over the webkit one", () => {
    const win = {
      SpeechRecognition: FakeRecognition,
      webkitSpeechRecognition: OtherRecognition,
    };

    expect(getSpeechRecognitionConstructor(win)).toBe(FakeRecognition);
  });

  it("falls back to webkitSpeechRecognition", () => {
    expect(getSpeechRecognitionConstructor({ webkitSpeechRecognition: OtherRecognition })).toBe(
      OtherRecognition
    );
  });

  it("returns null when neither exists", () => {
    expect(getSpeechRecognitionConstructor({})).toBeNull();
  });
});

describe("isSpeechRecognitionSupported", () => {
  it("reflects availability", () => {
    expect(isSpeechRecognitionSupported({ SpeechRecognition: FakeRecognition })).toBe(true);
    expect(isSpeechRecognitionSupported({ webkitSpeechRecognition: FakeRecognition })).toBe(true);
    expect(isSpeechRecognitionSupported({})).toBe(false);
  });
});

describe("createSpeechController", () => {
  it("throws when speech recognition is unsupported", () => {
    const callbacks = { onTranscript: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };

    expect(() => createSpeechController(callbacks, { win: {} })).toThrow(/support|available/i);
  });

  it("configures a single English utterance by default and starts it", () => {
    const { recognition } = setup();

    expect(recognition.lang).toBe("en-US");
    expect(recognition.continuous).toBe(false);
    expect(recognition.interimResults).toBe(true);
    expect(recognition.maxAlternatives).toBe(1);
    expect(recognition.start).toHaveBeenCalledTimes(1);
  });

  it("uses a custom language", () => {
    expect(setup("en-GB").recognition.lang).toBe("en-GB");
  });

  it.each([false, true])("forwards the combined transcript with isFinal=%s", (isFinal) => {
    const { callbacks, recognition } = setup();

    recognition.onresult?.({
      results: [
        { isFinal, 0: { transcript: "hello" } },
        { isFinal, 0: { transcript: " world" } },
      ],
    });

    expect(callbacks.onTranscript).toHaveBeenCalledTimes(1);
    const [text, final] = callbacks.onTranscript.mock.calls[0]!;
    expect(text.trim()).toMatch(/^hello\s+world$/);
    expect(final).toBe(isFinal);
  });

  it("forwards an error message", () => {
    const { callbacks, recognition } = setup();

    recognition.onerror?.({ error: "network", message: "network unreachable" });

    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0]![0]).toMatch(/network/i);
  });

  it("forwards the end event", () => {
    const { callbacks, recognition } = setup();

    recognition.onend?.();

    expect(callbacks.onEnd).toHaveBeenCalledTimes(1);
  });

  it.each(["stop", "abort"] as const)("allows calling %s() repeatedly", (method) => {
    const { controller, recognition } = setup();

    expect(() => {
      controller[method]();
      controller[method]();
    }).not.toThrow();
    expect(recognition[method]).toHaveBeenCalled();
  });
});
