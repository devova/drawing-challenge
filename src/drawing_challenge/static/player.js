import { api, byId, element, message, podium, templateUrl } from "./common.js?v=2";
import { drawingFeatures, loadScoring, similarity, unpackFeatures } from "./scoring.js";

const form = byId("join-form");
const canvas = byId("canvas");
const context = canvas.getContext("2d", { willReadFrequently: true });
const overlay = byId("preview-overlay");
const drawingRoom = byId("drawing-room");
const submitButton = byId("submit-drawing");
const storageKey = "merry-sketch-player";
const draftKey = "merry-sketch-draft";
const notices = byId("player-message");
const liveScoreText = byId("live-score");
const pokeButton = byId("poke-host");
const pokeReply = byId("poke-reply");
const pokeMessages = [
  "Are you crazy?",
  "The host is busy.",
  "You’d better listen to the presenter.",
  "Give the host a moment.",
  "Save that energy for the next drawing.",
];
const tools = [byId("pencil"), byId("eraser")];

let key = sessionStorage.getItem(storageKey);
let cv;
let state;
let round;
let gameClock = 0;
let loadingFeatures = false;
let reference;
let pointer = null;
let erasing = false;
let dirty = true;
let liveEnabled = true;
let lastLiveScore = null;
let pendingScore = null;
let sending = false;
let retryAt = 0;
let restoring = false;
let joinReady = false;
let loadingTools = false;
let savedDraft = sessionStorage.getItem(draftKey) ?? "";
let submittedRoundId = null;
let submittedImageUrl;

form.hidden = Boolean(key);
pokeButton.onclick = () => {
  const choices = pokeMessages.filter((reply) => reply !== pokeReply.textContent);
  message(pokeReply, choices[Math.floor(Math.random() * choices.length)]);
};

async function prepareScoring() {
  if (loadingTools || cv) return;
  loadingTools = true;
  byId("join-status").textContent = "Loading drawing tools…";
  try {
    ({ cv } = await loadScoring());
    byId("join-status").textContent = "";
    byId("join-button").disabled = !joinReady;
  } catch (error) {
    byId("join-status").textContent = error.message;
    byId("retry-tools").hidden = false;
    if (key) message(notices, error.message + " Reload this page to retry.", true);
  } finally {
    loadingTools = false;
  }
}

byId("retry-tools").onclick = () => {
  byId("retry-tools").hidden = true;
  prepareScoring();
};

async function loadAvatars() {
  try {
    const { avatars } = await api("/api/join-options");
    const picker = byId("avatar-picker");
    for (const [index, [symbol, name]] of Object.entries(avatars).entries()) {
      const radio = element("input");
      radio.type = "radio";
      radio.name = "avatar";
      radio.value = symbol;
      radio.checked = index === 0;
      const label = element("label", "", "avatar-option");
      label.title = name;
      label.append(radio, element("span", symbol, "avatar-symbol"), element("span", name, "sr-only"));
      picker.append(label);
    }
    joinReady = true;
    byId("join-button").disabled = !cv;
  } catch (error) {
    message(notices, error.message, true);
    setTimeout(loadAvatars, 2000);
  }
}

form.onsubmit = async (event) => {
  event.preventDefault();
  if (!cv || key) return;
  const data = Object.fromEntries(new FormData(form));
  byId("join-button").disabled = true;
  message(notices, "");
  try {
    const result = await api("/api/join", { method: "POST", data });
    key = result.key;
    sessionStorage.setItem(storageKey, key);
    adopt(result.state);
  } catch (error) {
    message(notices, error.message, true);
    byId("join-button").disabled = false;
  }
};

function winnersVisible(result) {
  return result?.phase === "finished" && Array.isArray(result.rankings);
}

async function showSubmittedDrawing(result) {
  const preview = byId("submitted-preview");
  const showDrawing = result?.player.score != null && result.phase !== "between" && !winnersVisible(result);
  const roundId = showDrawing ? result.current?.id ?? null : null;
  if (roundId === submittedRoundId) return;
  submittedRoundId = roundId;
  const image = byId("submitted-drawing");
  preview.hidden = true;
  image.removeAttribute("src");
  if (submittedImageUrl) {
    URL.revokeObjectURL(submittedImageUrl);
    submittedImageUrl = undefined;
  }
  if (!roundId) return;

  const draft = readDraft(roundId);
  if (draft) {
    image.src = draft;
    preview.hidden = false;
    return;
  }

  const drawingId = result.player.drawing_id;
  if (!drawingId) {
    submittedRoundId = null;
    return;
  }
  try {
    const blob = await api("/api/player/drawings/" + encodeURIComponent(drawingId), { key, asBlob: true });
    if (submittedRoundId !== roundId) return;
    submittedImageUrl = URL.createObjectURL(blob);
    image.src = submittedImageUrl;
    preview.hidden = false;
  } catch {
    // Retry from the next state poll while the submission stays confirmed.
    if (submittedRoundId === roundId) submittedRoundId = null;
  }
}

function adopt(result) {
  if (state && result.now < state.now) return;
  state = result;
  gameClock = result.now - performance.now();
  byId("player-identity").textContent = result.player.avatar + " " + result.player.name;
  if (result.current && ["preview", "drawing", "scoring"].includes(result.phase) && result.current.id !== round?.id) {
    startRound(result.current);
  }
  if (result.current?.filename && round?.id === result.current.id && !byId("preview-image").getAttribute("src")) {
    byId("preview-image").src = templateUrl(result.current.filename);
    byId("preview-image").alt = result.current.name;
  }
  if (result.phase === "lobby") clearDraft();
  showSubmittedDrawing(result);
  paint();
}

function startRound(current) {
  round = current;
  reference = null;
  loadingFeatures = false;
  pendingScore = null;
  retryAt = 0;
  dirty = true;
  pointer = null;
  erasing = false;
  restoring = false;
  tools[0].setAttribute("aria-pressed", "true");
  tools[1].setAttribute("aria-pressed", "false");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  byId("preview-image").removeAttribute("src");
  overlay.classList.remove("fading");
  overlay.hidden = true;
  lastLiveScore = null;
  liveScoreText.classList.remove("similarity-up", "similarity-down");
  liveScoreText.textContent = "";
  const draft = readDraft(current.id);
  if (!draft) {
    clearDraft();
    return;
  }
  const image = new Image();
  image.src = draft;
  restoring = true;
  image.decode().then(() => {
    if (round?.id === current.id) context.drawImage(image, 0, 0);
  }).catch(() => undefined).finally(() => {
    if (round?.id === current.id) restoring = false;
  });
}

async function retrieveFeatures() {
  if (!round || reference || loadingFeatures || !["preview", "drawing", "scoring"].includes(state?.phase)) return;
  const id = round.id;
  loadingFeatures = true;
  try {
    const features = await api("/api/features/" + id, { key });
    if (round.id === id) reference = unpackFeatures(features);
  } catch (error) {
    if (state.current?.id === id && error.status !== 404) message(notices, "Reconnecting to the round…", true);
  } finally {
    if (round.id === id) loadingFeatures = false;
  }
}

function paint() {
  if (!key || !state) return;
  form.hidden = true;
  const { phase, current, player } = state;
  const showWinners = winnersVisible(state);
  const active = ["preview", "drawing", "scoring"].includes(phase) && player.score === null;
  drawingRoom.hidden = !active;
  byId("waiting").hidden = active || showWinners;
  byId("player-finished").hidden = !showWinners;
  pokeButton.hidden = phase !== "between";
  if (pokeButton.hidden && !pokeReply.hidden) message(pokeReply, "");

  if (showWinners) {
    const final = byId("player-podium");
    const podiumRounds = state.completed_rounds ?? state.round_count;
    const snapshot = JSON.stringify([podiumRounds, state.rankings.map(({ name, total }) => [name, total])]);
    if (final.dataset.snapshot !== snapshot) {
      final.dataset.snapshot = snapshot;
      podium(final, state.rankings, podiumRounds);
      byId("final-total").textContent = "Your final score: " + player.total;
    }
  } else if (active) {
    const time = performance.now() + gameClock;
    const ready = time >= current.preview_start;
    const preview = time < current.preview_end;
    const left = Math.max(0, Math.ceil(((preview ? current.preview_end : current.draw_end) - time) / 1000));
    const canDraw = !preview && time < current.draw_end;
    overlay.hidden = !ready || (!preview && (time >= current.preview_end + 450 || overlay.hidden));
    overlay.classList.toggle("fading", !preview);
    byId("player-round").textContent = "ROUND " + state.round_number + " / " + state.round_count;
    byId("drawing-title").textContent = !ready ? "Get ready"
      : preview ? "Memorize the template" : "Draw " + current.name.toLowerCase();
    byId("player-clock").textContent = (preview ? Math.min(left, 5) : left) + "s";
    byId("player-clock").classList.toggle("urgent", !preview && left <= 5);
    for (const tool of tools) tool.disabled = !canDraw || pendingScore !== null;
    submitButton.disabled = !canDraw || pendingScore !== null || !reference || !cv || restoring;
    if (!preview && time >= current.draw_end && time <= current.close_at && performance.now() >= retryAt) submit();
    if (time > current.draw_end && !sending && player.score === null) {
      liveScoreText.classList.remove("similarity-up", "similarity-down");
      liveScoreText.textContent = time <= current.close_at ? "Submitting your drawing…" : "Waiting for the round to close…";
    }
  } else {
    const result = byId("round-result");
    result.hidden = player.score === null;
    result.textContent = player.score === null ? "" : player.score + " / 100";
    byId("waiting-icon").textContent = player.score !== null ? "✓" : "❄";
    byId("waiting-title").textContent = player.score !== null
      ? "Drawing submitted" : phase === "finished" ? "Game complete" : phase === "between" ? "Round complete" : "You’re in!";
    byId("waiting-description").textContent = phase === "lobby"
      ? "Waiting for the host to start the game."
      : phase === "finished" ? "Waiting for the host to reveal the winners."
        : phase === "between" ? "Waiting for the host to start the next round."
        : "Waiting for the round to finish.";
    byId("player-total").textContent = phase === "lobby" ? "" : "Total score: " + player.total;
  }
}

async function poll() {
  if (key) {
    try {
      const result = await api("/api/player", { key });
      message(notices, "");
      adopt(result);
      retrieveFeatures();
    } catch (error) {
      if (error.status === 401) {
        key = state = null;
        showSubmittedDrawing(null);
        sessionStorage.removeItem(storageKey);
        clearDraft();
        byId("player-identity").textContent = "";
        for (const id of ["waiting", "drawing-room", "player-finished"]) byId(id).hidden = true;
        form.hidden = false;
        byId("join-button").disabled = !cv || !joinReady;
        message(notices, error.message, true);
      } else {
        message(notices, "Connection interrupted. Reconnecting…", true);
      }
    }
  }
  setTimeout(poll, 750);
}

async function submit() {
  if (sending || !cv || !reference || restoring || !round) return;
  const id = round.id;
  sending = true;
  try {
    pendingScore ??= similarity(drawingFeatures(cv, canvas), reference);
    submitButton.disabled = true;
    submitButton.textContent = "Submitting…";
    const snapshot = canvas.toDataURL("image/png");
    cacheDraft(id, snapshot);
    const drawing = snapshot.split(",", 2)[1];
    const data = { round_id: id, score: pendingScore, drawing };
    adopt(await api("/api/submit", { method: "POST", data, key }));
  } catch (error) {
    if (state?.current?.id === id && state.player.score === null) {
      retryAt = performance.now() + 500;
      pendingScore = null;
      message(notices, error.message, true);
    }
  } finally {
    sending = false;
    submitButton.textContent = "Submit →";
  }
}

submitButton.onclick = submit;
for (const [index, tool] of tools.entries()) {
  tool.onclick = () => {
    erasing = index === 1;
    for (const [position, button] of tools.entries()) button.setAttribute("aria-pressed", String(position === index));
  };
}

function canMark() {
  const time = performance.now() + gameClock;
  return round && state?.player.score === null && state.current?.id === round.id &&
    time >= round.preview_end && time < round.draw_end && pendingScore === null && !restoring;
}

function position(event) {
  const rect = canvas.getBoundingClientRect();
  return [(event.clientX - rect.left) * canvas.width / rect.width,
    (event.clientY - rect.top) * canvas.height / rect.height];
}

let previous;
function mark(point) {
  const width = erasing ? 35 : 8;
  const ink = erasing ? "white" : "#203e34";
  context.beginPath();
  if (previous) {
    context.lineWidth = width;
    context.strokeStyle = ink;
    context.lineCap = "round";
    context.moveTo(...previous);
    context.lineTo(...point);
    context.stroke();
  } else {
    context.fillStyle = ink;
    context.arc(...point, width / 2, 0, Math.PI * 2);
    context.fill();
  }
  previous = point;
  dirty = true;
}

canvas.onpointerdown = (event) => {
  if (!canMark() || pointer !== null || event.button !== 0) return;
  pointer = event.pointerId;
  previous = null;
  canvas.setPointerCapture(pointer);
  mark(position(event));
};
canvas.onpointermove = (event) => {
  if (pointer !== event.pointerId || !canMark()) return;
  const points = event.getCoalescedEvents?.();
  for (const sample of points?.length ? points : [event]) mark(position(sample));
};
function readDraft(id) {
  const prefix = id + "|";
  return savedDraft.startsWith(prefix) ? savedDraft.slice(prefix.length) : "";
}

function cacheDraft(id, snapshot) {
  savedDraft = id + "|" + snapshot;
  try {
    sessionStorage.setItem(draftKey, savedDraft);
  } catch {
    // The current page still has the drawing if browser storage is full.
  }
}

function clearDraft() {
  if (!savedDraft) return;
  savedDraft = "";
  sessionStorage.removeItem(draftKey);
}

function saveDraft() {
  if (!round || state?.player.score !== null || drawingRoom.hidden || restoring) return;
  cacheDraft(round.id, canvas.toDataURL());
}

function release(event) {
  if (pointer !== event.pointerId) return;
  pointer = null;
  saveDraft();
}
canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = release;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveDraft();
  else paint();
});

liveScoreText.addEventListener("animationend", () => {
  liveScoreText.classList.remove("similarity-up", "similarity-down");
});

setInterval(() => {
  if (!cv || !reference || !dirty || !liveEnabled || !canMark() || document.hidden) return;
  const started = performance.now();
  const score = similarity(drawingFeatures(cv, canvas), reference);
  dirty = false;
  liveEnabled = performance.now() - started < 35;
  if (!liveEnabled) {
    liveScoreText.textContent = "";
    return;
  }
  if (score === lastLiveScore) return;
  const change = score - (lastLiveScore ?? score);
  lastLiveScore = score;
  liveScoreText.textContent = "Live similarity: " + score + " / 100";
  liveScoreText.classList.toggle("similarity-up", change > 0);
  liveScoreText.classList.toggle("similarity-down", change < 0);
}, 800);
setInterval(paint, 120);
prepareScoring();
loadAvatars();
poll();
