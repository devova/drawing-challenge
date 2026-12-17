# Christmas Drawing Challenge

A multiplayer Christmas drawing challenge for a host screen and players’ phones. The host chooses the line art and sets the drawing time for each round. Players see the template for five seconds, then draw from memory with a fixed-width pencil and an eraser.

## Run it

With Python 3.14 and [uv](https://docs.astral.sh/uv/), run:

```sh
uv run drawing-challenge --tunnel
```

Open the **Host** URL printed in your terminal. Display the QR code in **Join & rules** so players can join on their phones. Keep the host URL private. **Start the game** starts the first round, and **Start next round** advances once the previous timer and submission window have closed. **Finish game** ends the game using scores from completed rounds. You can finish early after at least one round has closed. Open **Winners** after the game ends to reveal the podium to players. On the host screen, **Current round** shows the template and reveals a grid of submitted drawings and scores after the round closes.

Public play uses the [anomalyco OpenTunnel CLI](https://github.com/anomalyco/opentunnel). The app asks it for a route to the local game port and uses the returned HTTPS URL in the QR code. For local play, omit `--tunnel` and open the printed Players URL in a separate tab. Use `--port` to change the default port of 8000. OpenTunnel keeps the route after the game exits. Remove the route with `opentunnel route remove` using the route name from `opentunnel route list` if you no longer need it.

## Rounds and scoring

In **Rounds**, click a template thumbnail to replace its image. You can also add images, rename rounds, change their durations, and use the arrows to reorder them. Simple dark outlines on a light or transparent background make the best templates. **Save rounds** compiles the templates and writes the order, durations, filenames, and features to `data/rounds.json`. The app uses that file and the uploaded images after a restart. Choose a different location with `--data-dir`. Nine templates are bundled. Starting a game saves any outstanding round changes first.

OpenCV.js loads in the browser from the pinned OpenCV build. Scoring compares outlines in both directions and checks the subject’s proportions after normalizing position and scale. Players see an optional live estimate when their phone scores quickly enough. A round accepts one score per player, and the server trusts that score. The phone needs to stay connected with the page open for automatic submission, which includes a three-second delivery window after the drawing timer ends.

The server holds lobby membership, drawings’ scores, and game progress in memory. An omitted submission earns zero points. Ties are ordered by who joined first. The same gold, silver, and bronze podium appears on the host screen and players’ phones.

The Winners celebration uses [Win Jingle by Fupi](https://opengameart.org/content/win-jingle), released under CC0.

Host playlist artwork: the supplied *Eartha Kitt Revisited* cover, [Vaughn Monroe’s original *Let It Snow!* record label](https://commons.wikimedia.org/wiki/File:Let_It_Snow!_Let_It_Snow!_Let_It_Snow!_(Recording_Cover).jpeg), and [Frank Sinatra’s *Ultimate Christmas*](https://www.qobuz.com/au-en/album/ultimate-christmas-frank-sinatra/0060255773482).
