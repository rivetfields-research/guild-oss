# Changelog

## 1.0.1

- Guild no longer freezes when the Chief of Staff lists or checks your browsers. Reading the profile lists of your own Chrome and Brave could stall the whole engine, and sometimes never came back; the window then showed "gateway websocket opening timed out" until you quit and reopened Guild. Guild now reads those lists in the background and gives up on a browser after 3 seconds (#96).

## 1.0.0

- Accounts and Models has a new **Google AI** sign-in. Sign in with your Google AI subscription and Guild's Gemini chats use your plan's monthly allowance instead of a paid API key. Google decides which plans can sign in (Google AI Ultra today, through its pilot ending Jan 9 2027). If Google says your plan isn't eligible, or the allowance runs out, use a Gemini API key, which still works as before (#92).
- Help > Report a Problem… opens a new GitHub bug report in your browser with your Guild version and macOS version filled in. Nothing is sent until you submit it (#83).
- The README now starts with what Guild is, a download link, what your Mac needs and what Guild can do. New guides: "Your first 5 minutes with Guild" (`docs/first-5-minutes.md`) and "Privacy" (`docs/privacy.md`), which lists what stays on your Mac and everything that leaves it (#83).
- Guild no longer shows the engine's name "openclaw" or tells you to run `openclaw` commands. After the Chief changes a setting, the chat says "Settings saved and Guild reloaded." instead of "Gateway restart config-patch ok … run openclaw doctor". Error messages in chats, Chief replies and the "Sessions remain unavailable" notice now say what to do in Guild (quit and reopen Guild, or open Settings). Plugin and channel descriptions drop the leading "OpenClaw", and the Chief's settings tool shows as "Guild" (#81).
- The background engine now shows as `guild-engine` in Activity Monitor and `ps` instead of `openclaw-gateway` (#63).
- Clicking a file in a chat's file list no longer just says "session file not found". If the file can't be opened, the panel now says why in plain words: it no longer exists (for example a file in another git worktree that was deleted or switched branches after the chat), it's outside the chat's workspace, it's a folder, it's a link Guild won't follow, or the chat has no workspace. Files that still exist in another worktree keep opening as before when the chat is allowed to read outside its workspace. The Gateway log now shows the reason too (`errorReason=missing`) (#73).
- Chats no longer stay "New session" in the sidebar. If Guild can't work out which model should write the title, or can't read the chat to find its first message, the chat now still gets a name; before, naming stopped and the chat kept no title. When the title model doesn't answer, the chat is named from the first few words of your first message, for example "Can you help me plan the…", instead of a random two-word name. Chats tied to a worktree keep the random name, because it also names the Git branch (#53).
- New setups no longer start on Claude Opus. When you connect an account, Guild picks an everyday model for it: Claude Sonnet for a Claude plan, GPT-6.1 Sol (not Astra or a "pro" model) for ChatGPT. It never picks Opus for you; you can still choose it in Accounts and Models. A model you already chose is left alone (#76).
- No more hidden fallback. If the model a chat uses fails and you haven't set up fallback models, the chat now shows the error and its reason instead of quietly answering with your default model (before, a GPT-6.1 Sol chat could be answered by Claude Opus without saying so). If you did set up fallbacks, the chat still marks the switch with "Model fallback: from → to" (#76).

## 0.7.6

- Removing workers through the Chief of Staff now reports what actually happened. A worker that left the roster is reported as removed, even when cleaning up its saved chats is still pending (Guild finishes that the next time it starts); before, the Chief said "That did not go through" and "status is unconfirmed" for workers that were already gone. If an approval can't be used because its access ended before the change ran, the Chief says the worker is still there, nothing changed, and asks you to approve again in the same chat (#69).
- Settings > Voice lists each realtime voice provider (OpenAI Realtime and GPT-Live, Google Gemini Live, xAI Grok Voice) with what it needs, for example "Needs a Gemini API key", and an Add key field that saves the key in Guild's secret store. Saved keys are never shown again; paste a new one to replace it. Gemini Live is now listed before Google is set up, and its row mentions the Gemini API free tier. Tap to talk > Configure in the chat opens straight to this section. Dictation and spoken replies on the Mac still work without a key (#68).

## 0.7.5

- The "Set up for me" buttons (Telegram, Google) and the "new worker" link now put their request in the Chief's message box. Before, the Chief chat opened with an empty box, because the redirect into an already open chat dropped the draft.
- Settings > Channels: Telegram's "Set up for me" button opens the Chief of Staff with a ready-made request. The Chief creates the bot with @BotFather in its own browser, saves the token to Guild's secret store after you approve, turns the channel on and sends you the bot's link. You only sign in to Telegram and press send.
- Accounts and Models: the Google guide has a "Set it up for me" button. The Chief does the five Google Cloud steps in its own browser, and you sign in to Google, then choose the downloaded file and sign in with Google as before.
- Settings > Channels shows each service's real name and logo (WhatsApp, Discord, Google Chat, Slack, Signal, iMessage, Nostr) instead of ids like "googlechat" and letter tiles, and no longer says "OpenClaw Telegram channel plugin" (#64).

## 0.7.4

- Switching the Chief's model no longer leaves the chat list stuck on "prepared model runtime owner is stale after config publication". A worker that was still starting when the new model setup arrived now waits for it and finishes starting, and if a message is still needed it says Guild is reloading the model setup instead of telling you to repair the agent database (#60).
- Accounts and Models has a new "Google (Gmail, Calendar, Drive)" section. It shows whether gog is installed (with the `brew install gogcli` command and a Copy button) and which Google accounts are connected. A step-by-step guide links to each Google Cloud page you need, checks the OAuth client file you download, and signs you in with Google from inside Guild (the guide publishes your own Google Cloud app for personal use, so the sign-in doesn’t expire every 7 days), so the Chief of Staff can read your inbox. Tokens stay in your Mac's Keychain (part of #8).
- Morning catch-up: ask the Chief "what did I miss" or "catch me up" and it answers in one short message: what each worker finished, what failed or started late and why, what's waiting on you (approvals and questions), and which schedules run later today, each item linked. The first time, it offers to send this every morning at 8:00 AM, which you can change or turn off under Automations (#35).
- New read-only `catch_up` tool for the Chief that gathers that digest from worker sessions, schedule history, pending approvals and questions. Sources it isn't allowed to read are listed as unchecked, never guessed (#35).
- When a worker finishes a task, the Chief now sees which worker did it, the model, how long it took, its tokens, and its cost when the provider has prices, for example "worker Trend Scout • model gpt-6.1 • runtime 2m10s • tokens 12.0k (in 10.0k / out 2.0k) • cost $0.04". Subscription and local models show no cost rather than $0.00 (#38).
- The chat's hand-off line adds the worker's time and cost when the worker reported them, for example "Worked with Trend Scout · 2m 10s · $0.04" (#38).
- Guild for Mac: the Usage page's agent breakdown is now called "By worker" (#38).
- The Chief keeps track of open loops: when you make a clear commitment ("I'll send the deck Friday", "remind me to follow up with Sam next week") it asks whether to track it, then keeps a short list of who, what, by when and where it came from. It can nudge you before a loop is due with a one-time scheduled reminder, closes loops when they're done, and lists loops due soon in morning briefings. New `open_loops` tool and built-in `open-loops` skill (#37).
- Guild updates itself: release builds check this repository's GitHub Releases and offer to restart into the new version.
- Briefings and research answers link every item to its source, mark unverified items on the item itself, and keep their links when sent by email or another channel. Scheduled runs get the same rule (#34).
- New built-in `guild-help` skill: the Chief knows where Guild's settings, accounts, workers, schedules, approvals, logs and computer-control permissions are, and reads the actual error or log before suggesting a fix instead of guessing (#36).
- Faster start: the Chief is checked and admitted before the other workers, so its chat is ready first; workspace panels wait quietly instead of failing while workers finish starting (#33).
- The Chief of Staff can remove workers again after you approve it (#12).
- Schedules run on time more often: a new "Open Guild at Login" item in the Guild menu, turned on automatically the first time you have a schedule (unless you already chose). (#28)
- While a scheduled task is due or running, Guild keeps the Mac from idle-sleeping so the run isn't cut off. A Mac that is already asleep or has its lid closed still can't be woken by Guild. (#28)
- A scheduled run that starts more than 10 minutes late now says so in its reply, for example "scheduled for 8:00 AM but started at 11:02 AM, 3 hours late". (#28)
- Making a schedule from a chat no longer fails with "unexpected property 'scheduledToolPolicy'" when the Chief copies an existing schedule. If the chat's saved data is damaged, Guild now says to start a new chat, not to run an `openclaw` command.
- Plugins installed before Guild moved its data folder (such as Box) load again: Guild finds them in their new place on start and repairs their link to the engine, instead of reporting "Install dir is missing" every time.
- Sidebar: under Worker chats, the owner filter no longer overlaps the Chief of Staff row, and the Chief's badges (like the unsent-draft pencil) sit on its row instead of alone underneath.
- The browser Guild drives is now called "guild" instead of "openclaw". Existing installs keep their sign-ins, and a saved "openclaw" profile or default moves to the new name. Inside Guild, error messages no longer tell you to run `openclaw doctor`.
- Intel Mac and Windows builds: `GUILD_TARGET_PLATFORM` and `GUILD_TARGET_ARCH` pick the target for the engine and packaging scripts (Apple Silicon stays the default), `package-win.mjs` makes a zipped Windows app, and a new "Build platforms" workflow builds and smoke-tests unsigned Intel Mac and Windows x64 zips on GitHub's runners. Neither has been tried on real hardware yet (#4, #5).
- Off macOS, the desktop app starts with the Mac-only parts turned off: computer control, the engine Guild sets up itself, the Mac voice, whisper.cpp from Homebrew and installing updates. Closing the last window quits.
- Schedules: a run that starts more than 3 hours late still delivers its result instead of silently dropping it (#49).
- Settings > Voice shows whether speech-to-text on this Mac is ready. If the speech model is missing, one click (after you see the size) downloads whisper.cpp's `small.en` model (488 MB) from Hugging Face into Guild's own folder, checks it against a pinned SHA-256, and shows progress with a Cancel button. Nothing downloads until you click (#7).
- If whisper.cpp itself is missing, Settings > Voice shows the command to install it (`brew install whisper-cpp`) with a Copy button and a Check again button. Guild now also finds `whisper-cli` on PATH, and reads models from its own folder as well as Homebrew's (#7).

## 0.7.3 (first open-source release)

- Chief of Staff with workers, schedules, and browser and computer control on macOS.
- Connect the models you already have: ChatGPT (Codex sign-in), Claude, GitHub Copilot, OpenRouter, API keys, or local models (Ollama, LM Studio).
- Voice: your Mac's own voice for replies; speech-to-text on your Mac with whisper.cpp; live conversation through OpenAI's GPT-Live with a ChatGPT sign-in.
- Accounts and Models window with sign out.
- Slideshow skill for social-media carousels and posting plans.
