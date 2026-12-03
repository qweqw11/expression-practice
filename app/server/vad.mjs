import * as ort from 'onnxruntime-node';
import { fileURLToPath } from 'node:url';

export const VAD_MODEL = 'silero-vad-v6.2.1';
let loading;
function model() {
  loading ??= ort.InferenceSession.create(fileURLToPath(new URL('./models/silero-vad/silero_vad.onnx', import.meta.url)),
    { executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1 }).catch((error) => { loading = null; throw error; });
  return loading;
}

// Every recording owns its recurrent state and 64-sample context. Never share
// those between requests, even though the immutable inference session is reused.
export async function detectSpeech(audio, { signal, threshold = 0.5, minSilenceMs = 500, minSpeechMs = 250 } = {}) {
  const session = await model();
  let state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
  let context = new Float32Array(64);
  const rate = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
  const count = audio.length / 2;
  const frames = [];
  for (let offset = 0; offset < count; offset += 512) {
    if (signal?.aborted) throw new Error('停顿检测已取消。');
    const data = new Float32Array(576);
    data.set(context);
    for (let n = 0; n < 512 && offset + n < count; n++) data[n + 64] = audio.readInt16LE((offset + n) * 2) / 32768;
    const output = await session.run({ input: new ort.Tensor('float32', data, [1, 576]), state, sr: rate });
    frames.push({ beginMs: offset / 16, endMs: Math.min(count, offset + 512) / 16, probability: output.output.data[0] });
    state = output.stateN;
    context = data.slice(-64);
  }
  return speechIntervals(frames, count / 16, { threshold, minSilenceMs, minSpeechMs });
}

export function speechIntervals(frames, durationMs, { threshold = 0.5, minSilenceMs = 500, minSpeechMs = 250 } = {}) {
  const ranges = [];
  let begin = null, silence = null;
  const save = (end) => { if (begin !== null && end - begin >= minSpeechMs) ranges.push({ beginMs: begin, endMs: end }); };
  for (const f of frames) {
    if (f.probability >= threshold) {
      if (begin === null) begin = f.beginMs;
      silence = null;
    } else if (f.probability < threshold - 0.15 && begin !== null) {
      silence ??= f.beginMs;
      if (f.endMs - silence >= minSilenceMs) { save(silence); begin = null; silence = null; }
    }
  }
  save(silence ?? durationMs);
  return ranges;
}
