// Records what the SDK sends to the speakers. The harness connects every node that the SDK connects to the
// destination of its AudioContext to this node as well. Posts {samples: Float32Array, frame} per render quantum
// in which any input is connected.
class E2eRecorder extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      const samples = input[0].slice();
      this.port.postMessage({ samples, frame: currentFrame }, [samples.buffer]);
    }
    return true;
  }
}

registerProcessor('e2e-recorder', E2eRecorder);
