import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

// PD-1108: SLIDE 오디오 녹음 — 이름 입력, 녹음/중지/재생/삽입, 미리 듣기, 실패 경로, 1단계 실행 취소, WAV 변환.

function m4a(len = 64) {
  const b = new Uint8Array(len).fill(7);
  b.set([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0, 0x4d, 0x34, 0x41, 0x20]);
  return b;
}

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-audio-record-pd1108" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const tool = h.host.__CONSORSOFFICE_CREATE_SLIDE_MEDIA__({ document: h.document, slideDeckState: [canvas.currentSlide()] }, canvas);
  return { h, canvas, tool };
}

function installRecorder(h, { bytes = m4a(), mime = "audio/mp4", fail = false } = {}) {
  const counters = { started: 0, stoppedTracks: 0 };
  class FakeRecorder {
    static isTypeSupported(type) { return type.split(";")[0] === mime.split(";")[0]; }
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || mime;
      this.state = "inactive";
    }
    start() {
      this.state = "recording";
      counters.started += 1;
      if (fail) queueMicrotask(() => this.onerror?.());
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([bytes], { type: this.mimeType }) });
      this.onstop?.();
    }
  }
  h.host.MediaRecorder = FakeRecorder;
  h.host.navigator.mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [{ stop() { counters.stoppedTracks += 1; } }] }),
  };
  return counters;
}

const $ = (h, id) => h.document.getElementById(id);
const statusOf = (h) => $(h, "slide-audio-record-status").textContent;

test("the recording dialog carries 이름, 녹음, 중지, 재생, 삽입 and 취소 with the official wording", async () => {
  const { h, tool } = await openSlide();
  assert.equal(tool.run("record-audio"), true);
  await flushAsyncTurns(5);
  const dialog = $(h, "slide-audio-record-dialog");
  assert.ok(dialog && (dialog.open || dialog.hasAttribute("open")));
  assert.equal($(h, "slide-audio-record-title").textContent, "오디오 녹음");
  const name = $(h, "slide-audio-record-name");
  assert.ok(name);
  assert.equal(name.value, "녹음");
  assert.equal(h.document.querySelector('#slide-audio-record-dialog label[for="slide-audio-record-name"]').textContent, "이름");
  assert.equal($(h, "slide-audio-record-status").textContent, "녹음을 시작하세요");
  assert.equal($(h, "slide-audio-record-timer").textContent, "00:00");
  assert.equal($(h, "btn-slide-record-toggle").textContent, "녹음");
  const play = $(h, "btn-slide-record-play");
  assert.equal(play.textContent, "재생");
  assert.equal(play.disabled, true);
  const insert = $(h, "btn-slide-record-insert");
  assert.equal(insert.textContent, "삽입");
  assert.equal(insert.disabled, true);
  assert.equal($(h, "btn-slide-record-cancel").textContent, "취소");
});

test("recording plays back for preview, inserts under the typed name and undoes in one step", async () => {
  const { h, canvas, tool } = await openSlide();
  const counters = installRecorder(h);
  const audioLog = { plays: 0, pauses: 0 };
  class FakeAudio {
    constructor(src) { this.src = src; this.onended = null; audioLog.created = (audioLog.created || 0) + 1; }
    play() { audioLog.plays += 1; return Promise.resolve(); }
    pause() { audioLog.pauses += 1; }
    removeAttribute(name) { if (name === "src") this.src = ""; }
    load() {}
  }
  h.host.Audio = FakeAudio;
  const created = [];
  const revoked = [];
  const origCreate = h.host.URL.createObjectURL;
  const origRevoke = h.host.URL.revokeObjectURL;
  h.host.URL.createObjectURL = (blob) => {
    const url = "blob:record-" + (created.length + 1);
    created.push({ url, type: blob.type, size: blob.size });
    return url;
  };
  h.host.URL.revokeObjectURL = (url) => { revoked.push(url); };
  try {
    assert.equal(tool.run("record-audio"), true);
    await flushAsyncTurns(5);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(8);
    assert.equal(counters.started, 1);
    assert.equal($(h, "btn-slide-record-toggle").textContent, "중지");
    assert.equal($(h, "btn-slide-record-play").disabled, true, "preview stays off while recording");
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(20);
    assert.equal(counters.stoppedTracks, 1);
    assert.match(statusOf(h), /녹음 완료/);
    const play = $(h, "btn-slide-record-play");
    assert.equal(play.disabled, false);
    assert.equal($(h, "btn-slide-record-insert").disabled, false);

    play.click();
    assert.equal(audioLog.plays, 1);
    assert.equal(audioLog.created, 1);
    assert.deepEqual(created, [{ url: "blob:record-1", type: "audio/mp4", size: 64 }]);
    assert.equal(play.textContent, "재생 중지");
    play.click();
    assert.equal(audioLog.pauses, 1);
    assert.deepEqual(revoked, ["blob:record-1"]);
    assert.equal(play.textContent, "재생");

    play.click();
    $(h, "slide-audio-record-name").value = "회의 소리";
    $(h, "btn-slide-record-insert").click();
    await flushAsyncTurns(20);
    assert.deepEqual(revoked, ["blob:record-1", "blob:record-2"], "insert ends the preview and lets go of its URL");
    const el = canvas.getElements()[0];
    assert.equal(el.mediaKind, "audio");
    assert.equal(el.alt, "회의 소리");
    assert.equal($(h, "status-command-feedback").textContent, "오디오 삽입");

    h.userClick(studioItem(h.document, "studio-undo"));
    await flushAsyncTurns(6);
    assert.equal(canvas.getElements().length, 0, "one undo removes the recorded audio");
  } finally {
    h.host.URL.createObjectURL = origCreate;
    h.host.URL.revokeObjectURL = origRevoke;
  }
});

test("a recorder container the page cannot keep becomes 16-bit PCM WAV and the typed name is cleaned", async () => {
  const { h, canvas, tool } = await openSlide();
  installRecorder(h, { bytes: new Uint8Array([1, 2, 3, 4]), mime: "audio/webm" });
  class FakeContext {
    async decodeAudioData() {
      return { numberOfChannels: 1, length: 4, sampleRate: 16000, getChannelData: () => new Float32Array([0, 0.5, -0.5, 1]) };
    }
    async close() {}
  }
  h.host.AudioContext = FakeContext;
  tool.run("record-audio");
  await flushAsyncTurns(5);
  $(h, "btn-slide-record-toggle").click();
  await flushAsyncTurns(8);
  $(h, "btn-slide-record-toggle").click();
  await flushAsyncTurns(20);
  assert.match(statusOf(h), /녹음 완료/);
  $(h, "slide-audio-record-name").value = "  내/소리<script>  ";
  $(h, "btn-slide-record-insert").click();
  await flushAsyncTurns(20);
  const el = canvas.getElements()[0];
  assert.equal(el.mediaKind, "audio");
  assert.equal(el.alt, "내소리script");
  const save = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__.serializeDeckPayload([canvas.currentSlide()], h.document, () => "");
  assert.equal(save.media[0].ext, "wav");
  const bytes = Buffer.from(save.media[0].dataBase64, "base64");
  assert.equal(bytes.length, 44 + 8);
  assert.equal(bytes.subarray(0, 4).toString("latin1"), "RIFF");
});

test("permission denial, recorder errors, empty and undecodable recordings are reported honestly", async () => {
  {
    const { h, tool } = await openSlide();
    h.host.MediaRecorder = class { static isTypeSupported() { return true; } start() {} stop() {} };
    h.host.navigator.mediaDevices = {
      getUserMedia: async () => { const err = new Error("denied"); err.name = "NotAllowedError"; throw err; },
    };
    tool.run("record-audio");
    await flushAsyncTurns(5);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(8);
    assert.equal(statusOf(h), "마이크 권한이 거부되었습니다");
    assert.equal($(h, "btn-slide-record-toggle").textContent, "녹음");
    assert.equal($(h, "btn-slide-record-play").disabled, true);
  }
  {
    const { h, tool } = await openSlide();
    installRecorder(h, { fail: true });
    tool.run("record-audio");
    await flushAsyncTurns(5);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(8);
    assert.equal(statusOf(h), "녹음하지 못했습니다");
    assert.equal($(h, "btn-slide-record-toggle").textContent, "녹음");
    assert.equal($(h, "btn-slide-record-insert").disabled, true);
  }
  {
    const { h, tool } = await openSlide();
    installRecorder(h, { bytes: new Uint8Array(0), mime: "audio/webm" });
    tool.run("record-audio");
    await flushAsyncTurns(5);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(8);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(20);
    assert.equal(statusOf(h), "녹음한 내용이 없습니다");
    assert.equal($(h, "btn-slide-record-toggle").disabled, false, "the record button works again after an empty take");
    assert.equal($(h, "btn-slide-record-toggle").textContent, "녹음");
    assert.equal($(h, "btn-slide-record-insert").disabled, true);
  }
  {
    const { h, tool } = await openSlide();
    installRecorder(h, { bytes: new Uint8Array([1, 2, 3, 4]), mime: "audio/webm" });
    delete h.host.AudioContext;
    tool.run("record-audio");
    await flushAsyncTurns(5);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(8);
    $(h, "btn-slide-record-toggle").click();
    await flushAsyncTurns(20);
    assert.equal(statusOf(h), "녹음한 소리를 준비하지 못했습니다");
    assert.equal($(h, "btn-slide-record-toggle").disabled, false);
    assert.equal($(h, "btn-slide-record-play").disabled, true);
    assert.equal($(h, "btn-slide-record-insert").disabled, true);
  }
});
