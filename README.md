# Dictée

Hear a short French sentence, write it with Apple Pencil or type it, and get it marked.

## Install in Home Assistant

Needs Home Assistant OS. In Settings › Apps (Add-ons in older versions), open the store, then the
top-right menu › Repositories, and add `https://github.com/benjec83/dictee`. Install **Dictée** and follow its
Documentation tab. It opens from the sidebar, behind your Home Assistant login.

To release an update: raise `version` in `config.yaml`, add a line to `CHANGELOG.md`, and push.

## Or run it on a computer

1. Needs Node 22 or later. Install once: `npm install`
2. Copy the example settings: `cp .env.example .env`, then put your Anthropic API key in `.env`.
3. Start: `npm start`. It prints the address to open on the iPad.

## Open it on the iPad

1. Put the iPad on the same Wi-Fi as the computer (not a guest network).
2. In Safari, open the printed address, for example `http://192.168.1.20:8099`. Type the `http://`.
3. Optional: Share › Add to Home Screen, to open it full-screen.

Keep the computer awake and `npm start` running. If the page won't load, allow incoming
connections for `node` in the computer's firewall. The IP address can change; run `npm start`
again to see the current one.

There is no login: anyone on your network can open the page and use your API credit.
Don't expose the port to the internet.

## Your history

Each marked session is saved as one file in `data/sessions/` (word marks, score details and pen
strokes). Copy that folder to back it up or move it; delete a file and restart to remove a session.
Set `DATA_DIR` to keep it somewhere else.

If the app misread your handwriting, tap it on the review screen and choose "I wrote this correctly", so it
doesn't count as your mistake.

Tap any word on the review screen for its English meaning, and **Show translation** for the whole
sentence. Both are saved with the session; sessions marked before this was added don't have them.

## Layout

- `server.js`: static files and the API: `passage`, `mark`, `fix`, `override`, `settings`, `history`, `session`; plus `GET health`
- `lib/ai.js`: prompts and the two Claude calls
- `lib/homeassistant.js`, `lib/json.js`: the same calls through an AI set up in Home Assistant
- `lib/marking.js`: decides right/wrong by comparing strings, and scores
- `lib/history.js`, `lib/stats.js`: saved sessions, and the numbers on the History screen
- `public/`: the page (`ink.js` pen canvas, `speech.js` voice, `review.js` marks)
- `npm test`: marking, history and stats tests
- `config.yaml`, `Dockerfile`, `repository.yaml`, `translations/`: Home Assistant packaging
