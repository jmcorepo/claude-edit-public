# Set up claude-edit on a Mac

## For the person

You need a Mac and Claude Code signed in to your own Claude account. Open Claude Code (in Warp, Terminal or the Claude app), paste this line, and press Return:

> Set up claude-edit on this Mac by following https://raw.githubusercontent.com/jmcorepo/claude-edit-public/main/SETUP.md

Claude does the rest. At most it asks you to paste one command into a terminal and type your Mac password.

## For Claude

The person is not technical, so do every step yourself and hand them only the one that needs their password. Before each step, tell them in one plain sentence what it does and roughly how long it takes. Each step ends on a check: move on when it passes.

1. **Homebrew.** Look for `brew` on PATH, then in `/opt/homebrew/bin` and `/usr/local/bin`; when found, load it for this session with `eval "$(<path>/brew shellenv)"`.
   When it is missing, it needs their password. Ask them to open a new terminal tab, paste the line below, type their Mac password when asked (nothing appears while they type, which is normal), press Return when asked, and tell you once it says "Installation successful":

       /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

   Then run the "Next steps" lines the installer printed, which add Homebrew to `~/.zprofile`, and load it for this session.
   Check: `brew --version` works.

2. **Tools.** `brew install node ffmpeg uv`.
   Check: `node --version` is 22.19 or later, and `ffmpeg -version`, `ffprobe -version`, `uv --version` and `git --version` all work.

3. **The code.** `git clone https://github.com/jmcorepo/claude-edit-public.git ~/claude-edit`. When `~/claude-edit` already exists, run `git -C ~/claude-edit pull --ff-only` instead.
   Check: `~/claude-edit/package.json` exists.

4. **Packages and the editor page.** In `~/claude-edit`: `npm install`, then `npm install --prefix editor/web`, then `npm run build`.
   Check: `npm test` passes.

5. **Downloads.** In `~/claude-edit`, with `HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1` set, run `node_modules/.bin/hyperframes browser ensure` (the headless Chrome that draws the graphics, about 200 MB). Then fetch the speech model so the first edit starts straight away (about 1.6 GB):

       say -o /tmp/claude-edit-hello.aiff "Hello, this is a test of the transcriber."
       uv run tools/transcribe.py /tmp/claude-edit-hello.aiff /tmp/claude-edit-hello.json

   Check: `/tmp/claude-edit-hello.json` lists words.

6. **Names.** Create `~/claude-edit/vocab.txt` with this first line: `# Names and terms the speakers use, one per line. The transcriber spells these correctly.` Ask the person once for names they say on camera (their company, products, people) and add one per line.
   Check: the file exists.

7. **Shortcut.** Add `alias claude-edit='cd ~/claude-edit && claude'` to `~/.zshrc` (`~/.bashrc` when their shell is bash), unless a `claude-edit` alias is already there.
   Check: `grep claude-edit` finds it in that file.

8. **Hand-off.** Tell the person, in these words or close to them:

   > All set. To edit a video, open a new terminal window, type `claude-edit` and press Return. (In the Claude app, open the `claude-edit` folder in your home folder instead.) The first time, Claude asks whether you trust the folder: choose Yes. Then drag your video file into the window and say how you want it to feel. It keeps itself up to date each time you start it.
