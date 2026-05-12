export function getPreferredAudioMimeType(): string {
  if (
    typeof window === "undefined" ||
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return "audio/webm";
  }

  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
  ];

  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

export function base64AudioToBlobUrl(
  base64: string,
  mimeType = "audio/mpeg",
): string {
  const normalizedBase64 = base64.includes(",")
    ? base64.split(",").pop() ?? ""
    : base64;
  const binary = window.atob(normalizedBase64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const blob = new Blob([bytes], { type: mimeType });

  return URL.createObjectURL(blob);
}

export function revokeBlobUrl(url?: string | null) {
  if (url) {
    URL.revokeObjectURL(url);
  }
}

export async function playSpeakerTestTone(): Promise<void> {
  const AudioContextCtor =
    window.AudioContext ||
    (window as typeof window & {
      webkitAudioContext?: typeof AudioContext;
    }).webkitAudioContext;

  if (!AudioContextCtor) {
    throw new Error("Web Audio API is not available in this browser.");
  }

  const audioContext = new AudioContextCtor();
  const oscillator = audioContext.createOscillator();
  const gainNode = audioContext.createGain();

  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(660, audioContext.currentTime);
  oscillator.frequency.linearRampToValueAtTime(
    880,
    audioContext.currentTime + 0.35,
  );

  gainNode.gain.setValueAtTime(0.0001, audioContext.currentTime);
  gainNode.gain.exponentialRampToValueAtTime(
    0.18,
    audioContext.currentTime + 0.02,
  );
  gainNode.gain.exponentialRampToValueAtTime(
    0.0001,
    audioContext.currentTime + 0.45,
  );

  oscillator.connect(gainNode);
  gainNode.connect(audioContext.destination);

  await audioContext.resume();
  oscillator.start();
  oscillator.stop(audioContext.currentTime + 0.48);

  await new Promise<void>((resolve) => {
    oscillator.onended = () => resolve();
  });

  await audioContext.close();
}
