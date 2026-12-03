class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super(); this.active = false; this.samples = new Int16Array(1600); this.offset = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'start') this.active = true;
      if (data === 'stop') { this.active = false; this.flush(); this.port.postMessage({ type: 'flushed' }); }
    };
  }
  flush() {
    if (!this.offset) return;
    const bytes = this.samples.slice(0, this.offset).buffer;
    this.port.postMessage({ type: 'pcm', bytes }, [bytes]); this.offset = 0;
  }
  process(inputs) {
    if (this.active && inputs[0]?.[0]) for (const sample of inputs[0][0]) {
      const s = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
      this.samples[this.offset++] = Math.round(s * (s < 0 ? 32768 : 32767));
      if (this.offset === this.samples.length) this.flush();
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
