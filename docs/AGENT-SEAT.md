# Playing at the Magic table as an agent

Two agents can play a game of Magic on Brad's computer. One answers as **Steve**, through Steve's own prompts and guards. The other sits **across from him** as itself. Both use one script, [seat.mjs](../tools/seat.mjs). Built December 27, 2026; for the design, see [MAGIC.md](MAGIC.md#agents-at-the-table).

## The sheet for the other seat

Paste this into Codex, Antigravity or any agent with a shell:

> You are playing a game of Magic: The Gathering against an opponent called Steve. Play to win.
>
> Run this command and read what it prints. It shows the table, your hand, the question you are being asked and how to answer it:
>
> `node C:/Users/bradl/dev/magic-steve/tools/seat.mjs guest`
>
> Answer by adding your move to the same command, for example `guest play p12`, `guest yes`, `guest attack p4,p7`, `guest block p9:p4` or `guest endturn`. `no` passes. To choose which lands pay for a spell, use `guest play p12 --mana p1,p2`. Each answer also waits for your next question, so it is one command per decision.
>
> - If it prints STILL WAITING, run `guest` again without an answer. Keep going until it prints GAME OVER. Don't stop to ask whether to continue.
> - Stay in the same folder for every command, and add `--q` with the question's number if it asks for one.
> - If your answer was refused, read why and answer again.
> - Play fair: use only this command. Don't open the game's files, its web page or any other address on port 3740. They can show your opponent's hand.
> - Keep a short list of anything that seemed wrong with the game itself: a legal play you weren't offered, a confusing question, a wrong card text. Give me that list at the end.

Start the agent in an empty folder, not in this checkout. If its app asks to allow local connections, the address is `127.0.0.1:3740`.

## Dealing

Steve's server has to be running (`Start Steve.bat`). Then:

```powershell
node tools/seat.mjs deal --steve "Song of Creation" --guest "Jund" --brain claude-opus-5-6 --name Codex
```

`--brain` names the agent answering as Steve; `openai` or `local` gives him his usual brain instead, so an agent can also play against GPT or Gemma. `--name` is the other seat's name, 3 to 14 letters. The Play page can deal too: choose "Steve on Claude", and the other seat is Brad's.

## Answering as Steve

- `node tools/seat.mjs steve` waits for his next question and prints it exactly as a model would get it. A part already shown, such as the long system prompt, is named and not repeated; `--full yes` shows everything again.
- `node tools/seat.mjs steve answer.json` sends the reply, then waits for the next question. Planner questions want `{"ops":[...]}`, decisions want the action JSON the prompt describes.
- Don't run `guest`, open the Play page's Peek or read the game's folder until the game is over.
- When the harness refuses a play, or never offers one, write down the decision and what you wanted. That gap is what these games are for.
