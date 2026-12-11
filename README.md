# bonneteer stage for SillyTavern

Watch your chat play out on 3D characters. Each message the character writes (and yours, if you like) is acted out in a small room beside the chat: walking over, sitting down, leaning, reaching for someone, looking, faces, handing things over.

It uses [bonneteer](https://github.com/forbone/bonneteer), a behaviour interpreter that turns the prose roleplay models already write into character animation, with **no second model call, no server, and nothing sent anywhere**: it runs as WebAssembly in the SillyTavern page, about half a millisecond per message, with any model or backend.

![SillyTavern with the stage beside the chat: Bram the innkeeper waves Ada in and points at a stool; she sits down, he brings her a mug, she drinks, and he goes and sits on the bench](docs/stage.gif)

> **A proof of concept.** In testing, a little under half of messages play fully right and about two in five have something visibly wrong. Long narration with several people goes wrong most often. When a message plays wrong, that is exactly what bonneteer needs: see [Reporting](#reporting-a-message-that-played-wrong).

## Install

In SillyTavern: **Extensions** (the stacked blocks icon) → **Install extension** → paste

```
https://github.com/forbone/bonneteer-sillytavern
```

The stage opens on the right, with the chat on the left. Drag the line between them to share the width; drag inside the stage to turn the camera, drag with the middle button to pan, and scroll to zoom. On a narrow screen it sits above the chat instead. The wand menu's **Stage** item, or `/stage`, shows and hides it.

It needs WebGL 2 (any recent desktop browser). Tested with SillyTavern 1.19.

## Who's in the room

Taken from the chat:

- **You**: your persona's name. Set your pronoun in the extension's settings. Once you've picked one, a line in the prompt tells the model too (`[Brann, the user's character, is referred to as he/him.]`), so it doesn't guess from your name. Renaming your persona keeps your pronoun and look.
- **The character**, or every active member of a group chat. Pronouns are guessed from the card; change them under **This chat** in the settings.
- **Narrator cards**: if the card is a narrator or game master rather than a person, tick *The card is a narrator*, and list the people in the story under *Other people in the story*, one per line: `Brann he` or `Ada she`. (Cards named "Narrator", "Game Master" and the like are ticked for you.)

At most six people fit.

## Where it happens

Each chat picks its place with the menu in the stage's title bar, **Where** under *This chat* in the settings, or `/stage scene room|bedroom|outside`:

- **Stone room**: the one it starts in, with a table, a bench, crates, a barrel and a chest.
- **Bedroom**: a bed against the wall with a chest at its foot, a rug, a bookshelf, and a little table with a candle and a drink by the window.
- **Outside, by a lake**: a meadow with a big tree to lean on, a fallen log and rocks to sit on, beside a lake with reeds and lily pads, trees all round. Nobody walks into the water, and there are no walls or door.

The places come from bonneteer's `scene-variants` branch (see [Updating the stage](#updating-the-stage)). The place is kept per character (or group), like the rest of *This chat*. The picker shows only while a chat with someone is open.

Tick **Tell the model where the chat happens and what's there** (in the settings) and a line goes into the prompt, so replies use what the stage has:

```
[Where this happens: outdoors, in a meadow beside a small lake with reeds and lily pads, with trees all
round. In it: a big tree, a fallen log with a mug on it and a bottle beside it, and two rocks. The
characters can use what's here (sit on it, lean on it, pick things up).]
```

It's off unless you tick it, as it changes what every reply is written from. Changing it moves everyone there, doing what the chat left them doing as far as the new place allows (outside there is no bench to sit on).

## How they look

Everyone starts with a look made from their name, so the same name is always the same person. To change one, open the look editor:

- **Your look**: the <i>user-pen</i> button in the stage's title bar, **Your look** in the settings, or `/stage me`. It's kept per persona.
- **A character's look**: the <i>person</i> button in the character editor (beside *Advanced definitions*), **Look** next to them in the settings, or `/stage look`. It's saved in the card itself (`data.extensions.bonneteer`), so it travels with the card when you share it. It works while creating a character too.
- **Other people in a narrator's story**: **Look** next to each in the settings; kept with the card's settings.

The editor shows them alone in the room while you work. Race and outfit come first; changing them keeps what you've set by hand. Below are body, face, colours (with swatches), hair, ears, horns and tails, and every garment. *Random*, *Random ♀* and *Random ♂* roll a new person. Nothing is kept until you press **Save**.

Tick **Also write it into the description** and Save puts the look into the card's description (or your persona's) in words, so the model sees the person you see:

```
## Appearance
Ada is a tall, slender elf woman with long, flowing golden hair, green eyes and fair skin. Her ears
are long and pointed. She wears a robe, sandals and a sash. Her clothes are mostly blue.
```

When you change the look again, that section is rewritten; if the description has no `## Appearance` heading, the section is added at the end. Nothing else in the description is touched, so if the card describes their looks somewhere else too, you may want to tidy that up. The editor shows the text before you save.

A look is stored as one line of text (`seed=7;race=elf;height=1.8;hair=#c62c30;...`): anything it leaves out comes from the seed.

## What it does with messages

When a message arrives (or you send one), it's read and played; messages queue up and play one after another. It reads the actions between asterisks and plain narration alike. Speech shows in a bubble over the speaker as it's said, babbled in a voice of their own (game style, not words), and the character's descriptions are told in a dark bubble, in a low narrator's voice, as they're acted out; your own messages are only acted out. Long lines wrap and scroll, four lines at a time. The sound starts once you've clicked or typed in the page (browsers' rule).

The room follows the chat. Swipe to another reply, regenerate one or delete it, and everyone goes back to where they were before it, then the new reply plays from there; edit the last message and it plays again. Reload the page or come back to the chat later, and everyone is where you left them: the room is rebuilt from the chat itself, at once (the last 120 messages), so there's nothing extra to save. Press **↻** in the panel (or `/stage replay`) to play the last message again, and the other arrow (or `/stage reset`) to put everyone back where they started.

`/stage status` lists what everyone is doing, which is handy when something looks wrong.

## Putting it right by hand

When a message plays wrong, press the <i>wrench</i> in the stage's title bar (or `/stage fix`) and write what should be happening, the way the narration would: `Ada sits on the bench next to you` (*you* is your persona). Press Enter or **Act** and it's acted out at once, over whatever was playing: the line being said is cut off and whoever it gives orders to does that instead. If none of it reads as an action, nothing changes and it says so. **Stand up** has everyone stand where they are, and **Back to places** puts everyone back where they started, props too.

A fix is kept with the message it put right, so the room comes back that way after a reload or a swipe back; each swipe keeps its own. **Undo** takes back the last fix made after the message the stage is at. `/stage fix Brann leans on the wall`, `/stage stand` and `/stage undo` do the same from the chat box. Fixes only change the stage: nothing is sent to the model. A flag report lists the fixes made after each message, as they say what should have happened.

## Reporting a message that played wrong

Every message has a **Flag** button. Click it, say what should have happened (optional), and either:

- **Save**: a report is saved on your computer, in SillyTavern's `data/<user>/user/files/` folder, as `bonneteer-flag-DATE.txt`. Nothing is sent anywhere.
- **Save and report on GitHub**: saves it too, and opens a new [bonneteer issue](https://github.com/forbone/bonneteer/issues) with the report filled in, for you to read and send.

The report holds the flagged message and the ones before it, who was in the room and your comment. **Speech in quotes is replaced with `"-"`**, so what anyone said stays private. The actions and descriptions stay, because they're what the stage acts out, and so do the names. The dialog shows exactly what's saved before you save it. Your flags are listed in the plug-in's settings, and `/stage flag` flags the last message.

Most fixes are a line in a text file of phrases, and every report makes the next person's chat play better.

## Updating the stage

`lib/` is bonneteer's browser build (`lib/VERSION` says which). It's built from bonneteer's [`scene-variants`](https://github.com/forbone/bonneteer/tree/scene-variants) branch, not `master`: the places in [Where it happens](#where-it-happens) (the bedroom, outside by a lake, and the tree, log and rock in them) live only on that branch, as they're for this plug-in rather than the core library. A build from `master` has only the stone room.

To rebuild it from a bonneteer checkout next to this one:

```sh
(cd ../bonneteer && git switch scene-variants && sh web/build.sh)   # needs Emscripten
sh update-lib.sh
```

## Support

If this plug-in is useful to you, you can support it on [Ko-fi](https://ko-fi.com/forbone).

## License

MIT, like bonneteer (`lib/LICENSE.bonneteer`).
