export const byId = (id) => document.getElementById(id);
export const templateUrl = (filename) => "/templates/" + encodeURIComponent(filename);

export function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export async function api(path, { method = "GET", data, key, body, asBlob = false } = {}) {
  const headers = {};
  if (key) headers["X-Player-Key"] = key;
  if (data !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(data);
  }
  const response = await fetch(path, { method, headers, body, cache: "no-store", signal: AbortSignal.timeout(7000) });
  if (!response.ok) {
    const { detail } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(typeof detail === "string" ? detail : "The server could not complete that request."), {
      status: response.status,
    });
  }
  return asBlob ? response.blob() : response.json();
}

export function message(node, text, isError = false) {
  node.textContent = text;
  node.classList.toggle("error", isError);
  node.hidden = !text;
}

export function podium(node, rankings, state) {
  const count = state.completed_rounds ?? state.round_count;
  const revealAt = state.winners_revealed_at ?? null;
  const players = rankings?.slice(0, 3) ?? [];
  const snapshot = JSON.stringify([count, revealAt, players.map(({ name, avatar, total }) => [name, avatar, total])]);
  if (node.dataset.podium === snapshot) return;
  node.dataset.podium = snapshot;

  if (!players.length) {
    node.replaceChildren(element("p", "The podium opens when the winners are revealed.", "empty-state"));
    return;
  }

  const slots = element("div", "", "podium");
  const duration = 3000;
  const elapsed = revealAt === null ? duration : Math.max(0, state.now - revealAt);
  if (elapsed < duration) {
    slots.classList.add("podium-growing");
    slots.style.setProperty("--podium-duration", duration + "ms");
    slots.style.setProperty("--podium-delay", -elapsed + "ms");
    setTimeout(() => slots.classList.remove("podium-growing"), duration - elapsed);
  }

  const medals = ["🥇", "🥈", "🥉"];
  const places = ["Gold", "Silver", "Bronze"];
  for (const index of [1, 0, 2]) {
    const player = players[index];
    const slot = element("article", "", "podium-slot place-" + index);
    const details = element("div", "", "podium-details");
    details.append(element("div", player?.avatar ?? "✧", "podium-avatar"),
      element("h3", player?.name ?? "Open place"),
      element("p", player ? player.total + " / " + count * 100 + " points" : "—"));
    slot.append(element("p", medals[index] + " " + places[index], "medal"), details);
    slots.append(slot);
  }
  node.replaceChildren(slots);
}
