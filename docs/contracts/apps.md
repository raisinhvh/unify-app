# Apps agents can use

An agent of a normal chat can start work in an app. The chat shows the work as a card, which opens the app at it, and the
line over the message box says that it is going on. Creatives is the first such app.

Types: `src/engine/apps/types.ts`.

## Decisions

- **One tool for all apps**, `use_app {app, action, input}`. Every app adds a few lines to its description, not a set of
  tools, so an agent that never uses apps pays little for them. Main chats have it; subagents and an app's own agents do not.
- **Only apps that are on.** The user enables each app in Apps (the feature `apps.<id>`). The tool leaves out an app that is
  off, its calls are refused before anything of it loads, and its old cards stay without a button.
- **Work goes on in the background.** `start` answers at once and the agent is told how it ended, so it never polls.
- **The card is a summary, saved with the chat.** The app stays the only owner of the work. A card that was active when
  Unify closed is shown as stopped.
- **The app draws its card.** Everything in `AppCard` outside `data` is the same for every app, so a card without a drawing
  of its own, and the line over the message box, work for any app.
- **An end is news, a user's own stop is not.** `tellAppNews` starts a turn in an idle chat and otherwise comes with the
  next tool result; the user is notified when that turn ends. What the user did themselves is an `aside`, which waits for the next turn. Wakes share the limit of
  agent messages (`MAX_MESSAGE_WAKES`), so nothing can keep a chat going forever.

## Adding an app

1. Write an `AgentApp` in `host/<app>App.ts` and add it to `APPS` in `host/apps.ts`. Each `usage` is one line the agent
   reads; `run` throws a readable error when something is wrong.
2. Call `host.showAppCard(chatId, card)` whenever the work changes. It sends a new state at once, bundles progress and
   leaves out what has not changed, so the app need not think about how often.
3. Call `host.tellAppNews(chatId, key, text)` once when it ends.
4. In `screens/apps/registry.ts` give the app its `chatCard`, a lazy component, and what opens one piece of work. Without
   them the card shows the title, status and a button.
5. The phone has views of its own: without one in `src/companion/screens/apps/registry.ts` the card there has no button.
   `setAppHost` in `screens/apps/state.ts` is how the phone opens them.

## Parts

| File | Does |
| --- | --- |
| `engine/apps/types.ts` | `AppCard`, `AgentApp` and its actions |
| `engine/apps/tool.ts` | The tool's text, and running a call |
| `engine/host/apps.ts` | The list of apps, cards to the chat, news to the agent |
| `engine/host/creativesApp.ts` | Creatives as such an app |
| `screens/apps/` | The card's frame, the plain card and the registry |

The card reaches the screen as `appEvent` and is a timeline entry of kind `app` with the id `app:<app>:<id>`, so an update
replaces the card where it stands.
