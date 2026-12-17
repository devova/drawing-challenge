import { byId, message } from "./common.js";

const tracks = [
  { file: "Santa Baybe.mp3", title: "Santa Baby", artist: "Eartha Kitt", cover: "eartha-kitt-revisited.png" },
  { file: "Let It Snow! Let It Snow! Let It Snow!.mp3", title: "Let It Snow! Let It Snow! Let It Snow!", artist: "Vaughn Monroe", cover: "vaughn-monroe.jpg" },
  { file: "Santa Claus Is Coming To Town.mp3", title: "Santa Claus Is Coming To Town", artist: "Frank Sinatra", cover: "frank-sinatra.jpg" },
];

const audio = byId("playlist-audio");
const play = byId("playlist-play");
const status = byId("playlist-status");
let index = 0;

function playTrack() {
  audio.play().catch((error) => {
    if (error.name !== "AbortError") message(status, "Press Play to continue.");
  });
}

function updatePlayButton() {
  const playing = !audio.paused && !audio.ended;
  const label = playing ? "Pause music" : "Play music";
  play.setAttribute("aria-label", label);
  play.title = label;
  play.firstElementChild.textContent = playing ? "❚❚" : "▶";
}

function selectTrack(next, resume = false) {
  index = (next + tracks.length) % tracks.length;
  const track = tracks[index];
  audio.src = "/static/sounds/" + encodeURIComponent(track.file);
  const title = byId("playlist-title");
  title.textContent = title.title = track.title;
  byId("playlist-artist").textContent = track.artist;
  byId("playlist-cover").src = "/static/sounds/covers/" + track.cover;
  message(status, "");
  updatePlayButton();
  if (resume) playTrack();
}

byId("playlist-prev").onclick = () => selectTrack(index - 1, !audio.paused && !audio.ended);
byId("playlist-next").onclick = () => selectTrack(index + 1, !audio.paused && !audio.ended);
play.onclick = () => {
  if (audio.paused || audio.ended) playTrack();
  else audio.pause();
};
audio.onplay = audio.onpause = updatePlayButton;
audio.onended = () => {
  if (index + 1 < tracks.length) selectTrack(index + 1, true);
  else updatePlayButton();
};
audio.onerror = () => message(status, "This audio file couldn’t be played.");

audio.volume = 0.5;
selectTrack(0);
