# Creatives

A screen where agents make pictures and videos in front of the user, with any of Unify's tools. The user watches
every step, changes things by hand or marks what is wrong, and keeps several going at once. It is an app in the Apps screen,
off until the user enables it there (`apps.creatives`). While it is off nothing else in Unify mentions or runs it.

Types: `src/engine/creatives/types.ts`, `picture.ts`, `timeline.ts` and `ports.ts`. Those files are the contract; this page is the why.

## Decisions

- **One large live view, other creatives down the left.** Not a grid.
- **No concept round.** The agent keeps going to a finished picture and stops only when it is truly stuck.
- **A picture is a list of layers** (`Creative.picture`). The user and the agent change it with the same changes
  (`applyChanges`), and every flat picture is composed from it (`compose.ts`), so the user's edits survive a rebuild.
  Layers exist only where pieces really are separate; a flat generated image stays one layer.
- **What the user set by hand stays** until a later note asks for a change and the agent passes `replace_user_edits`.
  Layers the user deleted are not quietly brought back.
- **The chat of a creative lives in the Creatives screen.** Chat lists leave it out (`SidebarSession.creative`), and so do
  the chat limit per project and "delete all". The screen shows it as a little chat in plain words (`CreativeChat.tsx`,
  `chatRows.ts`, `activity.ts`), and the creative's menu still opens it in full. When a creative is deleted, its chat
  becomes a normal one again (`CreativesHost.releaseChat`), so it is never in no list at all.
- **The user never waits.** Their edits apply at once, even during a render; the flat copies follow after a short pause.
- **Undo covers both** the user's and the agent's changes, in order, and lasts while Unify runs.
- **A style is how the agent works** (`process` in code). There are no built-in ones: each is a folder with
  `STYLE.md`, more notes, pictures and whatever else it needs, made for thumbnails or for videos. "No style" is the default. A creative whose style is gone keeps its name and gets no other style's instructions.
- **Styles are made in a normal chat**, not in a form: the built-in `creative-styles` skill tells the agent where the
  folder is and what goes in it, and the agent writes it with its own file tools, without being asked for permission
  there. The picker only opens such a chat with the request begun.
- **Agents here are kept apart** (`host/creativeAgents.ts`). They read and write no memory, get no global or project
  rules, and get only the skills scoped to "Creatives agents". Everyone does not include them. The chosen style decides
  how they work, and this is the same with no style. Workflows and toolpacks still work. Subagents they start are kept
  apart too. Cursor has no way to hide skills or rules from one agent, so there it is only told; a Codex shell command can still
  read a file outside.
- **An agent never changes a style, it suggests a change** (`creative_suggest_style`), like a pull request. The card in
  the creative's chat has a title, a description and, on demand, the exact edits. Accept (`creativeStyleChange`) writes
  them to the style folder; declined or unanswered ones change nothing. Edits are checked again on Accept, because the
  style may have changed since.
- **Every read checks the styles**, because nothing checks them while they are written. One with something wrong is shown
  with the reason and cannot be chosen. They are read again when the picker opens and when the turn of a normal chat ends. Every creative gets its own copy of the folder, so changing a style never disturbs running work.
- **Blender is one tool among others.** It starts on the first scene tool call, and its guide comes with that result.
  Without Blender only the scene tools fail. Nothing the user sees names it, except the error that says to install it.
- **The format is enforced by code.** Layers are composed at the format size, and a render of another size is refused.
- **Light when unused.** The screen is a lazy chunk, the engine part is created on first use, and Blender runs only
  while a creative uses its scene.
- **General.** Nothing in the app is about one game or engine. Project specifics come from the project's assets and the
  user's own styles.
- **A video is the same list with times.** Every layer also has `time` and is then a clip, so changes, protection, undo,
  effects and the director are the same code. The timeline is another view of the layers. `timeline.ts` turns the clips
  into the still picture of one frame, which `compose.ts` draws; preview, the agent's view and the export never differ.
- **A transition is how the next clip comes in** (`time.enter`). The clip before it on the track stays underneath.
- **Recordings are played from a small copy** and exported from the original. Clips hold `media/<uuid>.mp4` or `.m4a`.
- **The timeline shows work in progress** as `creativeMaking`, which is never saved.
- **A video is only written when it is exported**, by ffmpeg, which is found or installed like Blender.
- **Agents of normal chats can start one** (`CreativesApi.forAgent`, apps.md). Such a creative has `startedBy`: its chat
  shows it as a card, and its agent hears once how it ended (`awaiting`). The agent reaches only what it started itself.
- Later: a Premiere project export.

## Parts

| File | Does |
| --- | --- |
| `creatives/types.ts` | The contract with the screen and the scene server |
| `creatives/picture.ts` | Layers, effects and every change to them |
| `creatives/timeline.ts` | The picture of one frame of a video, and the changes of common timeline edits |
| `creatives/compose.ts` | Layers to pixels |
| `creatives/ffmpeg.ts` | Finds, installs and runs ffmpeg |
| `creatives/videoTools.ts` | `VideoTools`: brings recordings in, looks at them, draws frames, exports |
| `creatives/frameWorker.ts` | Draws the frames of an export away from the app's own thread |
| `creatives/edits.ts` | Undo, the agent's edits, a picture as text, what the user changed, hit test |
| `creatives/processes.ts` | What every creative agent is told |
| `creatives/sceneServer.py` | Runs inside Blender: scripts, captures, renders, subjects, checks |
| `creatives/blender.ts` | Finds Blender, starts the scene server, is its `SceneSession` |
| `creatives/store.ts` | Records, frames and layers on disk |
| `creatives/styles.ts` | Style folders: reads, checks, copies and removes them |
| `creatives/stylesFolder.ts` | Where they are, and whether a path is in there |
| `media/skills/creative-styles/` | The skill for making a style. Repeats the limits, effects and transitions; a test compares them |
| `creatives/assets.ts` | Project files a brief can @mention |
| `creatives/tools.ts` | Tool definitions and argument checks |
| `creatives/video.ts` | What the manager does only for videos |
| `creatives/manager.ts` | Everything that happens to a creative; answers requests and tool calls |
| `creatives/card.ts`, `host/creativesApp.ts` | A creative in the chat that started it, and what agents can do here |
| `host/creatives.ts` | Connects the manager to chats, approvals, messages and pictures |
| `host/creativeAgents.ts` | What the agents here may see and touch |
| `screens/apps/` | The Apps screen; `registry.ts` lists the apps |
| `screens/creatives/` | The Creatives app |

## Data

`~/.unify/creatives/<id>/`: `creative.json` (with the layers), `layers/*.png`, `frames/*.jpg`, `final.png`. Videos also
have `media/`: for each recording the copy the screen plays (`<uuid>.mp4` or `.m4a`), `<uuid>.strip.jpg`, the original
when it is small enough to copy, and `<uuid>.json` (`MediaInfo` plus where the original is). With a 3D
scene also `scene.blend` (saved after every step). Milestones: `milestones/<id>.json` (layers) and `<id>.blend`. A style is
`~/.unify/creatives/styles/<id>/`: `STYLE.md` (name, description, kind and cover at the top) and the files it came with;
a creative works from a copy in `style/` of its chat's folder. Layer files nothing refers to are deleted at load, never while running,
because undo can need them.

A 3D render of chosen subjects is cropped to what is visible in it, so its box hugs the subject. A later render fits that
crop again, unless the user or the agent set another one.

`frame` is the flat small copy of the picture. The 3D scene's own view is `sceneShot`; while there is no layer it is
the frame too. `subjects` and `checks` always describe the 3D scene.

## The agent's tools

They are offered only to the chat behind a creative, next to Unify's normal tools. "Scene" tools need Blender. Every result ends
with what the user changed and the undelivered notes, if there are any.

| Tool | Arguments | Result |
| --- | --- | --- |
| `creative_edit` | `label`, `edits`, `replace_user_edits?` | Changes layers as one step, all or nothing |
| `creative_picture` | `layer?`, `small?` | Every layer with its values, and the composed picture |
| `creative_stage` | `label`, `code` | Scene: runs the Python; printed output, subjects, checks and the new look |
| `creative_look` | `view?`, `subject?`, `small?` | Scene: a picture without changing anything or adding a step |
| `creative_render` | `layer`, `label`, `subjects?`, `samples?` | Scene: renders into a layer, keeping what was set on it |
| `creative_milestone` | `name` | Saves the layers, and the scene if there is one |
| `creative_restore` | `name` | Goes back to a milestone, keeping what the user changed since |
| `creative_suggest_style` | `title`, `description`, `changes` | Shows the user a change to the chosen style. Nothing is written until they accept |
| `creative_finish` | `summary` | Composes the final picture. Refused with no visible layer |

## What the screen is sent

Before the `creativeChanged` that holds a result: `creativeEdited` with exactly the applied changes, and after a scene
script `creativeSceneMotion`. Export writes a PNG composed fresh from the layers.

## Corrections while it works

A note is saved at once. If the agent is working, the note is attached to its next creative tool result, which works with
every provider and loses no work. If the turn ends with notes left, or the agent was idle, the notes are sent as a prompt.
A marked area is given as its position plus the names of the layers under it, or of the subjects when there are no layers.

Pause cancels the turn. Resume sends a prompt to continue. After a restart of Unify, work that was running is paused.

## Older creatives

A creative without layers gets its final or latest picture as one layer. A milestone without saved layers restores its
picture the same way.

## Scripts and permission

The agent's Python can do anything Blender can, including touch files. Starting a creative says so, and that is the
consent for that creative's `creative_stage` calls. The reckless-command guard still applies to them, and every other tool
keeps the chat's normal approvals.
