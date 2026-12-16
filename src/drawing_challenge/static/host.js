import { api, byId, element, message, podium, templateUrl } from "./common.js";
import { drawingFeatures, loadScoring, packFeatures, squareImage } from "./scoring.js";

const tabs = [...document.querySelectorAll('[role="tab"]')];
const list = byId("round-list");
const phases = {
  lobby: "Lobby open", preview: "Template preview", drawing: "Drawing in progress",
  scoring: "Scoring", between: "Round complete", finished: "Game complete",
};
let rounds = [];
let state;
let gameClock = 0;
let busy = false;
let dirty = false;
let configured = false;

function selectTab(tab) {
  for (const button of tabs) {
    const selected = button === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    byId(button.getAttribute("aria-controls")).hidden = !selected;
  }
}

for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(tab);
    const positions = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 };
    if (!(event.key in positions)) return;
    event.preventDefault();
    const next = tabs[(positions[event.key] + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  });
}

byId("show-invite").onclick = () => {
  selectTab(byId("tab-invite"));
  byId("tab-invite").focus();
};

function iconButton(symbol, title, action, disabled = false) {
  const button = element("button", symbol, "icon-button");
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.disabled = disabled;
  if (disabled) button.dataset.unavailable = "true";
  button.onclick = action;
  return button;
}

function markDirty() {
  dirty = true;
  message(byId("save-message"), "Unsaved changes.");
}

function editRounds() {
  list.replaceChildren();
  rounds.forEach((round, index) => {
    const row = element("article", "", "round-row");
    row.append(element("span", String(index + 1).padStart(2, "0"), "round-order"));
    const thumbnail = element("button", "", "thumbnail");
    thumbnail.type = "button";
    thumbnail.title = "Replace template";
    thumbnail.setAttribute("aria-label", "Replace template for round " + (index + 1));
    const image = new Image();
    image.src = round.localUrl || templateUrl(round.filename);
    image.alt = "";
    thumbnail.append(image);
    const file = element("input");
    file.type = "file";
    file.hidden = true;
    file.accept = byId("add-file").accept;
    thumbnail.onclick = () => file.click();
    file.onchange = () => chooseFile(file, index);
    row.append(thumbnail, file);

    const fields = element("div", "", "round-fields");
    const name = element("input", "", "round-name");
    name.value = round.name;
    name.maxLength = 24;
    name.required = true;
    name.setAttribute("aria-label", "Round " + (index + 1) + " name");
    name.oninput = () => {
      round.name = name.value;
      markDirty();
      updateControls();
    };
    fields.append(name, element("span", round.originalName || round.filename, "filename"));
    row.append(fields);

    const duration = element("label", "", "duration-field");
    const seconds = element("input");
    seconds.type = "number";
    seconds.min = 1;
    seconds.max = 180;
    seconds.step = 1;
    seconds.required = true;
    seconds.value = round.duration;
    seconds.setAttribute("aria-label", "Round " + (index + 1) + " duration in seconds");
    seconds.oninput = () => {
      round.duration = seconds.valueAsNumber;
      markDirty();
      updateControls();
    };
    duration.append(seconds, element("span", "sec"));
    row.append(duration);

    const actions = element("div", "", "round-actions");
    const move = (offset) => {
      const other = index + offset;
      [rounds[index], rounds[other]] = [rounds[other], rounds[index]];
      markDirty();
      editRounds();
      list.children[other].querySelector(".round-name").focus();
    };
    actions.append(
      iconButton("↑", "Move round up", () => move(-1), index === 0),
      iconButton("↓", "Move round down", () => move(1), index === rounds.length - 1),
      iconButton("×", "Remove round", () => {
        if (round.localUrl) URL.revokeObjectURL(round.localUrl);
        rounds.splice(index, 1);
        markDirty();
        editRounds();
        (list.children[Math.min(index, rounds.length - 1)]?.querySelector(".round-name") || byId("add-round")).focus();
      }, rounds.length === 1),
    );
    row.append(actions);
    list.append(row);
  });
  updateControls();
}

function chooseFile(input, index) {
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    message(byId("save-message"), "Choose an image smaller than 12 MB.", true);
    return;
  }
  const round = rounds[index];
  if (round?.localUrl) URL.revokeObjectURL(round.localUrl);
  const values = {
    file, localUrl: URL.createObjectURL(file), originalName: file.name,
    filename: "", features: null,
  };
  if (round) Object.assign(round, values);
  else rounds.push({ name: file.name.replace(/\.[^.]+$/, "").slice(0, 24) || "New template", duration: 30, ...values });
  markDirty();
  editRounds();
  list.children[index].querySelector(".round-name").focus();
}

byId("add-round").onclick = () => byId("add-file").click();
byId("add-file").onchange = () => chooseFile(byId("add-file"), rounds.length);

function updateControls() {
  const phase = state?.phase;
  const editing = phase === "lobby" && configured && !busy;
  for (const field of list.querySelectorAll("input, button")) field.disabled = !editing || !!field.dataset.unavailable;
  byId("add-round").disabled = !editing || rounds.length >= 24;
  byId("save-rounds").disabled = !editing || (!dirty && rounds.every((round) => round.features));
  byId("start-game").disabled = !editing || !state.rankings.some((player) => player.online);
  byId("next-round").disabled = busy || phase !== "between";
  byId("reset-game").hidden = phase !== "finished";
  byId("reset-game").disabled = busy;
}

async function saveRounds() {
  for (const field of list.querySelectorAll(".round-name, .duration-field input")) {
    if (!field.checkValidity() || !field.value.trim()) {
      field.focus();
      throw new Error("Give each round a name and a whole-number duration from 1 to 180 seconds.");
    }
  }
  if (!dirty && rounds.every((round) => round.features)) return;
  dirty = true;
  message(byId("save-message"), "Preparing templates…");
  const saved = [];
  for (const round of rounds) {
    if (!round.features) {
      const { cv } = await loadScoring();
      const image = new Image();
      image.src = round.localUrl || templateUrl(round.filename);
      await image.decode().catch(() => { throw new Error("Couldn’t open the image for " + round.name + "."); });
      const canvas = squareImage(image);
      const features = drawingFeatures(cv, canvas);
      if (!features) throw new Error("Add visible outlines to the template for " + round.name + ".");
      if (round.file) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("Couldn’t convert the image for " + round.name + ".");
        const uploaded = await api("/api/host/templates", { method: "POST", body: blob });
        round.filename = uploaded.filename;
      }
      round.features = packFeatures(features);
    }
    const { name, duration, filename, features } = round;
    saved.push({ name: name.trim(), duration, filename, features });
  }
  const result = await api("/api/host/rounds", { method: "PUT", data: { rounds: saved } });
  for (const round of rounds) if (round.localUrl) URL.revokeObjectURL(round.localUrl);
  rounds = saved;
  dirty = false;
  editRounds();
  applyState(result);
  message(byId("save-message"), "Rounds saved.");
}

async function action(task, errorId) {
  if (busy) return;
  busy = true;
  updateControls();
  message(byId(errorId), "");
  try {
    await task();
  } catch (error) {
    message(byId(errorId), error.message, true);
    if (errorId === "action-message" && byId("save-message").textContent === "Preparing templates…") {
      message(byId("save-message"), "");
    }
  } finally {
    busy = false;
    updateControls();
  }
}

byId("save-rounds").onclick = () => action(saveRounds, "save-message");
for (const [id, control] of [["start-game", "start"], ["next-round", "next"], ["reset-game", "reset"]]) {
  byId(id).onclick = () => action(async () => {
    if (control === "start") await saveRounds();
    applyState(await api("/api/host/action/" + control, { method: "POST" }));
  }, "action-message");
}

function updateRankings() {
  const container = byId("ranking");
  if (container.dataset.snapshot === JSON.stringify(state.rankings)) return;
  container.dataset.snapshot = JSON.stringify(state.rankings);
  if (!state.rankings.length) {
    container.replaceChildren(element("p", "Waiting for players to join. Share the QR code in Join & rules.", "empty-state"));
    return;
  }
  const table = element("table", "", "ranking-table");
  const head = table.createTHead().insertRow();
  for (const label of ["Rank", "Player", "Rounds", "Total"]) {
    const cell = element("th", label);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  for (const player of state.rankings) {
    const row = body.insertRow();
    row.insertCell().textContent = String(player.rank).padStart(2, "0");
    row.insertCell().append(element("span", player.avatar + " " + player.name, "ranking-player"),
      element("span", player.online ? "Connected" : "Away", player.online ? "online" : "offline"));
    const scores = row.insertCell();
    for (const score of Object.values(player.scores)) scores.append(element("span", score, "score-pill"));
    if (!scores.childNodes.length) scores.textContent = "—";
    row.insertCell().append(element("strong", player.total));
  }
  container.replaceChildren(table);
}

let podiumKey;
function applyState(result) {
  if (state && result.now < state.now) return;
  state = result;
  gameClock = state.now - performance.now();
  const count = state.rankings.filter((player) => player.online).length;
  byId("connected").textContent = count + " connected";
  byId("presence").classList.toggle("is-live", count > 0);
  byId("phase-label").textContent = phases[state.phase];
  byId("phase-label").dataset.phase = state.phase;
  updateRankings();
  updateControls();
  const winners = state.phase === "finished" ? state.rankings : null;
  const nextPodiumKey = JSON.stringify(winners);
  if (nextPodiumKey !== podiumKey) {
    podiumKey = nextPodiumKey;
    podium(byId("host-podium"), winners, state.round_count);
  }

  const image = byId("projection-image");
  image.hidden = !state.current;
  byId("projection-title").textContent = state.current?.name || "Current template";
  byId("projection-note").textContent = state.current
    ? "Round " + state.round_number + " of " + state.round_count
    : "The template appears when a round starts.";
  if (state.current && image.getAttribute("src") !== templateUrl(state.current.filename)) {
    image.src = templateUrl(state.current.filename);
    image.alt = state.current.name;
  }
  paintClock();
}

function paintClock() {
  if (!state) return;
  const active = ["preview", "drawing"].includes(state.phase);
  const track = byId("timer-track");
  track.hidden = !active;
  const title = byId("control-title");
  const description = byId("control-description");
  if (active) {
    const preview = state.phase === "preview";
    const end = preview ? state.current.preview_end : state.current.draw_end;
    const duration = preview ? 5 : state.current.duration;
    const left = Math.max(0, (end - gameClock - performance.now()) / 1000);
    title.textContent = preview && gameClock + performance.now() < state.current.preview_start
      ? "Get ready" : Math.ceil(Math.min(left, duration)) + " seconds";
    description.textContent = "Round " + state.round_number + " · " + state.current.name;
    byId("timer-progress").style.width = Math.min(100, 100 * left / duration) + "%";
    return;
  }
  const details = {
    lobby: ["Ready to play?", "Invite players and start when everyone has joined."],
    scoring: ["Time’s up", "Collecting the final scores."],
    between: ["Round complete", state.submitted + " drawings scored. Start the next round when ready."],
    finished: ["That’s a wrap!", "The final scores are in. Open Winners to see the podium."],
  };
  [title.textContent, description.textContent] = details[state.phase];
}

async function poll() {
  try {
    applyState(await api("/api/host"));
    message(byId("connection-error"), "");
  } catch (error) {
    message(byId("connection-error"), error.message, true);
  } finally {
    setTimeout(poll, 800);
  }
}

async function configure() {
  try {
    const settings = await api("/api/host/settings");
    rounds = settings.rounds;
    configured = true;
    editRounds();
    byId("join-qr").src = "/api/host/qr";
    const link = byId("join-link");
    link.href = link.textContent = settings.join_url;
    if (!settings.public) {
      byId("link-description").textContent = "Local preview. Start with --tunnel to get the QR code for players’ phones.";
    }
    byId("copy-link").onclick = async () => {
      await navigator.clipboard.writeText(settings.join_url);
      byId("copy-link").textContent = "Link copied";
      setTimeout(() => { byId("copy-link").textContent = "Copy player link"; }, 1600);
    };
  } catch (error) {
    message(byId("connection-error"), error.message, true);
    if (error.status !== 403) setTimeout(configure, 2000);
  }
}

window.addEventListener("beforeunload", (event) => {
  if (dirty) event.preventDefault();
});

updateControls();
configure();
poll();
setInterval(paintClock, 150);
