// Camera capture with a head-turn liveness check. Frames never leave the device; only the 128-number template is sent.
import { api, h, modal } from './core.js';

let loading;
function loadModels() {
  loading ||= Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri('/vendor/models'),
    faceapi.nets.faceLandmark68Net.loadFromUri('/vendor/models'),
    faceapi.nets.faceRecognitionNet.loadFromUri('/vendor/models'),
  ]).catch((e) => { loading = null; throw e; });
  return loading;
}

const gap = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));

async function liveness(video, say, frame, alive) {
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
  let deadline = Date.now() + 45000;
  let stage = 0;
  let first = null;
  const samples = [];
  while (alive()) {
    if (Date.now() > deadline) throw new Error('Face scan timed out. Try again in better light');
    await new Promise((r) => setTimeout(r, 120));
    const found = await faceapi.detectAllFaces(video, options).withFaceLandmarks().withFaceDescriptors();
    if (!first && !samples.length) deadline = Math.max(deadline, Date.now() + 40000); // slow devices: time starts once a face is seen
    frame.classList.toggle('good', found.length === 1);
    if (found.length !== 1) { say(found.length ? 'Only one person should be in view' : 'Place your face inside the circle'); continue; }
    const p = found[0].landmarks.positions;
    const turn = (p[30].x - p[0].x) / (p[16].x - p[0].x); // 0.5 = facing the camera
    const straight = Math.abs(turn - 0.5) < 0.09;
    if (stage === 0) {
      say('Look straight at the camera');
      if (straight) { first = found[0].descriptor; stage = 1; }
    } else if (stage === 1) {
      say('Now slowly turn your head to one side');
      if (Math.abs(turn - 0.5) > 0.14) stage = 2;
    } else {
      say('Great. Look straight again and hold still');
      if (straight && gap(first, found[0].descriptor) < 0.5) samples.push(found[0].descriptor);
      if (samples.length === 3) return Array.from({ length: 128 }, (_, i) => (samples[0][i] + samples[1][i] + samples[2][i]) / 3);
    }
  }
  return null;
}

// Resolves to { nonce, descriptor }, or null if the user closed the window.
export function scanFace(title) {
  return new Promise((resolve, reject) => {
    const video = h('video', { autoplay: true, playsinline: true, muted: true });
    video.muted = true;
    const frame = h('div', { class: 'camera' }, video);
    const status = h('p', { class: 'step', 'aria-live': 'polite' }, 'Starting camera…');
    const say = (t) => { if (status.textContent !== t) status.textContent = t; };
    let stream; let open = true; let done = false;
    const stop = () => { open = false; stream?.getTracks().forEach((t) => t.stop()); };
    const finish = (fn, value) => { if (done) return; done = true; fn(value); };
    const close = modal(title, h('div', {}, frame, status), () => { stop(); finish(resolve, null); });
    (async () => {
      if (!navigator.mediaDevices) throw new Error('The camera needs a secure (https) connection');
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 480, height: 480 } })
        .catch(() => { throw new Error('Allow camera access to verify your face'); });
      if (!open) return stop();
      video.srcObject = stream;
      await video.play();
      say('Loading face recognition…');
      await loadModels();
      const { nonce } = await api('/face/challenge');
      const descriptor = await liveness(video, say, frame, () => open);
      if (descriptor) finish(resolve, { nonce, descriptor });
    })().catch((e) => finish(reject, e)).finally(() => { if (done && open) close(); });
  });
}
