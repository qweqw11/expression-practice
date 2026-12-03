// Browser recordings may be WebM or MP4. Decode locally and resample instead of
// mislabelling compressed bytes as PCM or requiring a separate audio host.
export function encodePcm16(samples) {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
    view.setInt16(index * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true);
  });
  return new Uint8Array(buffer);
}

export function pcmToWav(bytes, sampleRate = 16000) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  function text(offset, value) { [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0))); }
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes.length, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, bytes.length, true);
  return new Blob([header, bytes], { type: 'audio/wav' });
}

export function pcmRecording(bytes) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return { audio: btoa(binary), sampleRate: 16000, durationMs: bytes.length / 32, playbackBlob: pcmToWav(bytes) };
}

export async function recordingToPcm(blob) {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AudioContext || !OfflineContext) throw new Error('当前浏览器无法转换录音，请换用 Chrome 或 Edge，或先输入文字。');
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (!decoded.length || decoded.duration > 180) throw new Error('录音为空或超过 3 分钟，请重新录制。');
    const offline = new OfflineContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource();
    source.buffer = decoded; source.connect(offline.destination); source.start();
    const rendered = await offline.startRendering();
    const bytes = encodePcm16(rendered.getChannelData(0));
    return pcmRecording(bytes);
  } catch (error) {
    if (error.message.includes('录音')) throw error;
    throw new Error('无法读取这段录音，请回听确认或重新录制。');
  } finally { await context.close(); }
}
