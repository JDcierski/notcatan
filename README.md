# Hexlands

A free, serverless, browser-based hex-island trading game for any number of friends.
It runs on plain static hosting (GitHub Pages is perfect): there is no backend to run or pay for.

## Put it online with GitHub Pages (about 2 minutes)

1. Create a new GitHub repository (public is simplest) and upload everything in this folder
   (`index.html`, `app.js`, `game.js`, `board3d.js`, `net.js`, `config.js`, `style.css`, the `vendor/` folder, and optionally `test/` and this README).
2. In the repo go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute your game is live at `https://<your-username>.github.io/<repo-name>/`.

Send that link to your friends. Nothing else to install or host.

## How to play

1. One person opens the site, enters a name and clicks **Create a game**. They are the **host**.
2. The host shares the 5-letter room code (or the **Copy invite link** button).
3. Friends open the link (or type the code under "join a friend"), pick a name and they appear in the lobby.
   Anyone can change their name and colour in the lobby.
4. The host sets the victory-point target and starts the game. Seating order is randomised.

### Board size scales with the table

| Players | Island | Notes |
|---|---|---|
| 2-4 | 19 hexes | classic board, 9 harbours |
| 5-6 | 30 hexes | 5-6 player extension: bigger bank (24 of each resource), 34 development cards, 11 harbours, **Special Building Phase** |
| 7+ | 37, 61, ... hexes | keeps growing: more resources, harbours, development cards and number tokens |

The room can hold up to 24 players.

## 3D board

The board is 3D by default: chunky tiles with trees, hills, sheep, wheat, mountains and dunes, number tokens, harbours, and animated roads, settlements, cities and robber.

- **Rotate:** drag. **Zoom:** scroll wheel or pinch. **Pan:** right-drag, shift-drag or two fingers.
- Buttons on the board: rotate 45 degrees either way, reset view, and **2D** / **3D** to switch to the flat board (your choice is remembered).
- You place pieces, move the robber and so on by clicking the glowing spots on the 3D board, exactly like the flat one.
- If a device has no WebGL, the game falls back to the flat board automatically.
- Rendering uses Three.js r149 (MIT licence), included in `vendor/` so nothing extra is downloaded.

## How it works without a server

This is **peer-to-peer**: the host's browser runs the game and every other player connects straight to it over WebRTC (via the PeerJS library).
The free public PeerJS matchmaking service is only used for the first introduction and never sees game traffic.

What that means in practice:

- **The host must keep their tab open** (ideally on a laptop/desktop, not a phone that falls asleep).
- If a guest refreshes or loses connection, they rejoin their seat automatically with their cards intact.
- If the host refreshes, the game resumes from where it was (it is saved in the host's browser) and players reconnect by themselves.
  If the host closes the tab, they can click **Resume** on the home page later.
- If someone drops out for good and it's their turn, the host gets a **Skip** button that resolves their turn automatically.
- Hidden information (hands, unplayed development cards) is only ever sent to the player it belongs to, but because the host's browser holds the whole game, a determined host could peek using developer tools. Fine for friends; not for tournaments.
- A few networks (some mobile carriers, school/office Wi-Fi) block direct peer connections. If a friend can't connect, see `config.js` to add a TURN relay.

## Rules implemented

Full base game: setup (snake order, second settlement pays out), dice and production with bank shortages, robber and discarding on a 7, stealing,
roads/settlements/cities with the real piece limits and the distance rule, longest road (with road-breaking), largest army,
development cards (knight, road building, year of plenty, monopoly, victory points; not playable the turn they are bought; one per turn),
player trading, bank trading, 3:1 and 2:1 harbours, and the 5-6 player Special Building Phase.
The game ends the moment a player reaches the target on their own turn.

## Tests

The rules engine has no dependencies and also runs in Node:

```
node test/sim.js          # bot-played games at 2-12 players with consistency checks
node test/e2e3d.js 3      # browser test of the 3D board (needs Playwright), arg = players
```

The browser tests (`test/e2e*.js`) use Playwright with a small in-memory stand-in for PeerJS (`test/mockpeer.js`) and are only for development.

## Files

- `game.js` - the rules engine (runs in the host's browser)
- `board3d.js` - the 3D board renderer
- `vendor/three.min.js` - Three.js r149 (+ `THREE-LICENSE`)
- `net.js` - peer-to-peer rooms, reconnects, save/resume
- `app.js`, `index.html`, `style.css` - the interface
- `config.js` - optional TURN / custom matchmaking settings
