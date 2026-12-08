# Liar’s Dice

A browser game for 2–6 players. Create a private table, share the six-character code, and bluff your way to the last die. Each player's roll stays private until a call reveals the table.

## Play online

Open [Liar’s Dice](https://liars-dice.shortbard6.chatgpt.site), create a room, and share the code with your friends. Everyone opens the same link. The hosted game keeps rooms in Cloudflare D1 and expires them after two hours without a room action.

## Run locally

Requires Node.js 20 or later. From the repository directory:

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000). To test with multiple players on one computer, open the URL in separate tabs or browser profiles. Each player enters a name and uses the code from the host's lobby.

For other devices on your local network, run `HOST=0.0.0.0 npm start` and share the server computer's LAN address and port. For internet play, deploy the Node server on a reachable host behind HTTPS. The host must support long-lived HTTP responses for live updates. Set `PORT` to override port 3000. Everyone in a room uses the same server instance.

Room state lives in memory and clears on restart or after two hours without a room action. Reloading the game in the same tab restores your seat while the room is open. The host can remove a disconnected player to keep the game going.

## Rules

Each bid claims that at least that many dice of the specified face are on the whole table. To raise, increase the quantity or keep the quantity and increase the face. Call **Liar** to challenge the current bid. If the bid holds, the caller loses a die. Otherwise the bidder loses one. The last player with dice wins.

| Rule set | Starting dice | Settings |
| --- | --- | --- |
| Standard | 5 | Count only the bid face |
| Wild Ones | 5 | Ones count toward any bid. An opening bid uses faces 2–6. Switching to ones requires at least half the current quantity, rounded up. Switching back requires double the quantity plus one. |
| Quick Play | 3 | Adds **Exact**. On your turn, call the exact count to win back one die up to the starting limit. An incorrect call costs one die. |
| Custom | 2–6 | Independently toggle Wild Ones and Exact calls. |

The opening player is chosen at random. After a Liar call, the player who lost a die opens the next round. After an Exact call, the caller opens. If that player is eliminated, the next player with dice opens. Wild Ones uses Perudo-style raises. [Perudo rules reference](https://dice-together.com/dice-games/liars-dice/)

## Tests

```sh
npm test
```

Build the hosted Worker with `npm ci` and `npm run build:site`. The Sites deployment binds a D1 database named `DB` and applies the SQL migration in `drizzle/`.
