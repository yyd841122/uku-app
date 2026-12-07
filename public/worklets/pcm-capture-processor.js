/**
 * AudioWorkletProcessor that accumulates 128-sample Web Audio render quanta
 * into 2048-sample frames with 50% overlap (hop size = 1024) and posts
 * Transferable Float32Array buffers to the main thread.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.frameSize = opts.frameSize || 2048;
    this.hopSize = opts.hopSize || 1024;
    this.ringBuffer = new Float32Array(this.frameSize);
    this.writeOffset = 0;
    this.samplesSinceEmit = 0;
    this.filled = false;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channelData = input[0];
    const len = channelData.length;

    for (let i = 0; i < len; i++) {
      this.ringBuffer[this.writeOffset] = channelData[i];
      this.writeOffset = (this.writeOffset + 1) % this.frameSize;
      this.samplesSinceEmit += 1;

      if (!this.filled && this.writeOffset === 0) {
        this.filled = true;
      }

      if (this.filled && this.samplesSinceEmit >= this.hopSize) {
        this.samplesSinceEmit = 0;
        const frame = new Float32Array(this.frameSize);
        const firstPartLen = this.frameSize - this.writeOffset;
        frame.set(this.ringBuffer.subarray(this.writeOffset), 0);
        if (this.writeOffset > 0) {
          frame.set(this.ringBuffer.subarray(0, this.writeOffset), firstPartLen);
        }
        this.port.postMessage(
          {
            type: 'pcm-frame',
            pcm: frame,
            sampleRate,
            currentTime,
          },
          [frame.buffer]
        );
      }
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
