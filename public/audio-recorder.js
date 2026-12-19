// Microphone Voice Recorder for Instant Barge-in / Voice Interruption Q&A
// Records via MediaRecorder + real-time AnalyserNode level meter, then resamples to 16kHz 16-bit mono WAV Base64 for Gemini inlineData

window.VoiceRecorder = (function () {
  let mediaStream = null;
  let mediaRecorder = null;
  let audioChunks = [];
  let audioCtx = null;
  let analyser = null;
  let rafId = null;
  let isRecording = false;
  let startTimestamp = 0;

  function floatTo16BitPCM(float32Array) {
    const buffer = new ArrayBuffer(float32Array.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < float32Array.length; i++) {
      let s = Math.max(-1, Math.min(1, float32Array[i]));
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Uint8Array(buffer);
  }

  function encodeWav16kMono(float32Samples, sampleRate = 16000) {
    const pcmBytes = floatTo16BitPCM(float32Samples);
    const dataSize = pcmBytes.byteLength;
    const wavBuffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(wavBuffer);

    function writeStr(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, dataSize, true);

    const out = new Uint8Array(wavBuffer);
    out.set(pcmBytes, 44);
    return out;
  }

  function uint8ToBase64(uint8) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < uint8.length; i += chunkSize) {
      const sub = uint8.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  }

  async function blobTo16kWavBase64(blob) {
    const arrayBuf = await blob.arrayBuffer();
    const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
    try {
      const decoded = await decodeCtx.decodeAudioData(arrayBuf);
      const targetRate = 16000;
      const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
      const offlineCtx = new OfflineAudioContext(1, frameCount, targetRate);
      const source = offlineCtx.createBufferSource();
      source.buffer = decoded;
      source.connect(offlineCtx.destination);
      source.start(0);
      const rendered = await offlineCtx.startRendering();
      const channelData = rendered.getChannelData(0);
      const wavBytes = encodeWav16kMono(channelData, targetRate);
      return {
        base64: uint8ToBase64(wavBytes),
        durationSec: decoded.duration,
      };
    } finally {
      decodeCtx.close().catch(() => {});
    }
  }

  async function startRecording(onLevelChange) {
    if (isRecording) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("当前浏览器环境不支持麦克风访问，请通过 http://localhost:8765 打开本页面。");
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      if (err.name === "NotAllowedError") {
        throw new Error("麦克风权限被拒绝，请在浏览器地址栏左侧允许麦克风访问。");
      }
      if (err.name === "NotFoundError") {
        throw new Error("未检测到可用的麦克风设备，请检查耳机或麦克风连接。");
      }
      throw new Error("无法启动麦克风: " + err.message);
    }

    audioChunks = [];
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(mediaStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    function updateMeter() {
      if (!isRecording || !analyser) return;
      analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
      const avg = sum / dataArray.length / 255; // 0.0 ~ 1.0
      if (typeof onLevelChange === "function") {
        onLevelChange(Math.min(1, avg * 2.4));
      }
      rafId = requestAnimationFrame(updateMeter);
    }

    mediaRecorder = new MediaRecorder(mediaStream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        audioChunks.push(e.data);
      }
    };

    mediaRecorder.start(100);
    isRecording = true;
    startTimestamp = Date.now();
    updateMeter();
  }

  function cleanupResources() {
    isRecording = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    analyser = null;
  }

  async function stopRecording() {
    if (!isRecording || !mediaRecorder) {
      cleanupResources();
      return null;
    }

    const elapsedMs = Date.now() - startTimestamp;

    return new Promise((resolve, reject) => {
      mediaRecorder.onstop = async () => {
        try {
          const mimeType = mediaRecorder.mimeType || "audio/webm";
          const rawBlob = new Blob(audioChunks, { type: mimeType });
          cleanupResources();

          if (elapsedMs < 450 || rawBlob.size < 200) {
            reject(new Error("录音时间太短，请说话后再点击结束发送。"));
            return;
          }

          const wavResult = await blobTo16kWavBase64(rawBlob);
          resolve(wavResult);
        } catch (err) {
          cleanupResources();
          reject(err);
        }
      };

      try {
        mediaRecorder.stop();
      } catch (err) {
        cleanupResources();
        reject(err);
      }
    });
  }

  function cancelRecording() {
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.onstop = null;
      try {
        mediaRecorder.stop();
      } catch {}
    }
    cleanupResources();
  }

  function getIsRecording() {
    return isRecording;
  }

  return {
    startRecording,
    stopRecording,
    cancelRecording,
    getIsRecording,
  };
})();
